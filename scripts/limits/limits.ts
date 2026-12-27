// CI: the size and complexity limits (ADR 0032). oxlint's own rules hold every
// file to them. Code that was over a limit when it was added is listed in
// baseline.json with its figures, and this script holds the listed code to
// those figures plus a little room.
//
// - `limits.ts` (`pnpm limits`, in ci.yml after the lint) measures with
//   oxlint under a config of its own, on every code file git knows, named one
//   by one: no lint config, ignore file or file name takes code out. Fails on
//   code over a limit that isn't listed, a listed figure above its ceiling, a
//   listed figure that has fallen and wasn't recorded, a recorded figure that
//   isn't over its limit, and a comment that disables one of the four rules.
// - `--record [ref]` writes baseline.json and the generated end of
//   .oxlintrc.json, which turns each rule off for the files listed under it. It
//   keeps the figure recorded at `ref` where the measured one is within its
//   ceiling, so room that was used never becomes the new starting point.
// - `--growth [ref]` (limits.yml) compares the recorded figures with those at
//   `ref`: for each package and rule, neither the total over the limit nor the
//   largest figure may rise, and nothing else in scripts/limits may change,
//   without the maintainer's `limits-raised` label. The label counts only in
//   the event that adds it. Pull requests run `main`'s copy of this file, so
//   it imports nothing from the repo.
//
// `ref`, for `--record` and `--growth`, is the base: HEAD^1 in CI, and without
// one, where the branch left main. On a milestone's task branch, pass the
// milestone branch.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob, resolve } from 'node:path';

const BASELINE = 'scripts/limits/baseline.json';
const LINT_CONFIG = '.oxlintrc.json';
export const RAISED_LABEL = 'limits-raised';

/** What baseline.json records for a file, by oxlint rule. */
export const RULES = ['max-lines', 'max-lines-per-function', 'complexity', 'max-depth'] as const;
export type Rule = (typeof RULES)[number];

/** A listed file: its figures over each limit, largest first, and why it stays listed. */
export type Entry = Partial<Record<Rule, number[]>> & { reason?: string };
export type Baseline = Map<string, Entry>;

const TESTS = ['test', 'spec', 'bench', 'browser-bench'].map((kind) => `**/*.${kind}.*`);
/** Files with the longer length limit. */
const LONG = [...TESTS, '**/__fixtures__/**'];
/** Files with no function length limit: `describe` and `it` callbacks, in tests and shared suites. */
const NO_FUNCTION_LIMIT = [
  ...TESTS,
  'packages/bus/test/engine-conformance.ts',
  'packages/dom/src/testing/conformance.ts',
];
/** Records of past experiments: no limits. */
const NO_LIMITS = ['docs/investigations/**'];
/** Tracked files the lint leaves out: built scripts, and code that stands for users'. */
const IGNORED = [
  'docs/diagrams/viewer-*.js',
  'docs/diagrams/*.mjs',
  'scripts/docs/fence-app/**',
  'packages/cli/src/migrate/*/fixtures/**',
];
/** The extensions oxlint reads, in any case: it skips `.TS`, and a skipped file fails the check. */
const KINDS = 'ts tsx mts cts js jsx mjs cjs vue svelte astro'
  .split(' ')
  .map((k) => `:(icase)*.${k}`);

const codeLines = (max: number): object => ({ max, skipBlankLines: true, skipComments: true });
const off = (rules: readonly Rule[]): object => Object.fromEntries(rules.map((r) => [r, 'off']));

const LIMITS: Record<Rule, number> = {
  'max-lines': 500,
  'max-lines-per-function': 200,
  complexity: 20,
  'max-depth': 4,
};
const LONG_LIMIT = 800;

/** The limits as oxlint rules. */
const LIMIT_RULES = {
  'max-lines': ['error', codeLines(LIMITS['max-lines'])],
  'max-lines-per-function': [
    'error',
    { ...codeLines(LIMITS['max-lines-per-function']), IIFEs: true },
  ],
  complexity: ['error', { max: LIMITS.complexity, variant: 'modified' }],
  'max-depth': ['error', { max: LIMITS['max-depth'] }],
};
/** The same limits for .oxlintrc.json, with their exceptions. */
const OVERRIDES = [
  { files: ['**'], rules: LIMIT_RULES },
  { files: LONG, rules: { 'max-lines': ['error', codeLines(LONG_LIMIT)] } },
  { files: NO_FUNCTION_LIMIT, rules: off(['max-lines-per-function']) },
  { files: NO_LIMITS, rules: off(RULES) },
];

const matches = (path: string, globs: readonly string[]): boolean =>
  globs.some((g) => matchesGlob(path, g));

/** The limit for a file, by its path from the repo's root. */
export function limitOf(rule: Rule, path: string): number {
  if (matches(path, NO_LIMITS)) return Infinity;
  if (rule === 'max-lines-per-function' && matches(path, NO_FUNCTION_LIMIT)) return Infinity;
  return rule === 'max-lines' && matches(path, LONG) ? LONG_LIMIT : LIMITS[rule];
}

/** The highest figure a recorded one may reach: 5% more lines, 2 more for complexity, no more depth. */
export function ceiling(rule: Rule, recorded: number): number {
  if (rule === 'complexity') return recorded + 2;
  return rule === 'max-depth' ? recorded : Math.floor(recorded * 1.05);
}

const isFigure = (x: unknown): x is number => typeof x === 'number';
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** A sorted copy (the scripts' `lib` has no `toSorted`). */
function sorted<T>(items: Iterable<T>, order?: (a: T, b: T) => number): T[] {
  const out = [...items];
  out.sort(order);
  return out;
}
const descending = (figures: number[]): number[] => sorted(figures, (a, b) => b - a);

/** baseline.json's text as a map. Throws on anything it doesn't know. */
export function parseBaseline(text: string): Baseline {
  const json: unknown = JSON.parse(text);
  if (!isObject(json)) throw new Error(`${BASELINE} isn't an object`);
  const out: Baseline = new Map();
  for (const [path, value] of Object.entries(json)) {
    if (!isObject(value)) throw new Error(`${BASELINE}: ${path} isn't an object`);
    const entry: Entry = {};
    for (const [key, field] of Object.entries(value)) {
      const rule = RULES.find((r) => r === key);
      const figures: unknown[] = Array.isArray(field) ? field : [];
      if (rule && figures.length > 0 && figures.every(isFigure)) entry[rule] = descending(figures);
      else if (key === 'reason' && typeof field === 'string') entry.reason = field;
      else
        throw new Error(
          `${BASELINE}: ${path} has an unknown "${key}", or a figure not over its limit`,
        );
    }
    out.set(path, entry);
  }
  return out;
}

/** The recorded figures that aren't over their limit: they would pay for growth elsewhere. */
export const within = (baseline: Baseline): string[] =>
  [...baseline].flatMap(([path, entry]) =>
    RULES.filter((rule) => entry[rule]?.some((n) => n <= limitOf(rule, path))).map(
      (rule) => `${path}: ${rule} is recorded at or under its limit: run \`pnpm limits --record\``,
    ),
  );

/** One line per file, sorted by path, so two PRs that change different files merge. */
export function formatBaseline(baseline: Baseline): string {
  const lines = sorted(baseline.keys()).map(
    (p) => `  ${JSON.stringify(p)}: ${JSON.stringify(baseline.get(p))}`,
  );
  return `{\n${lines.join(',\n')}\n}\n`;
}

/** Something over a limit, where oxlint found it. */
export interface Item {
  path: string;
  rule: Rule;
  figure: number;
  line: number | undefined;
}

/** What oxlint's JSON report on `files` files says is over a limit, largest first. Throws on a report it can't read in full. */
export function parseReport(text: string, files: number): Item[] {
  const json: unknown = JSON.parse(text);
  if (!isObject(json) || !Array.isArray(json['diagnostics']) || json['number_of_files'] !== files)
    throw new Error(
      `oxlint didn't read all ${files} files: it skips names with \`.min.\` or \`-min.\` and extensions in capitals, so rename those. ${text.slice(0, 300)}`,
    );
  const out: Item[] = [];
  for (const d of json['diagnostics'] as unknown[]) {
    if (!isObject(d)) throw new Error('oxlint reported something unreadable');
    const { code, message, filename } = d;
    const rule = RULES.find((r) => code === `eslint(${r})`);
    const figure = /\((\d+)\)|complexity of (\d+)/.exec(String(message));
    if (!rule || !figure || typeof filename !== 'string')
      throw new Error(`unexpected report from oxlint: ${JSON.stringify(d)}`);
    const line = /"line":(\d+)/.exec(JSON.stringify(d))?.[1];
    out.push({
      path: filename,
      rule,
      figure: Number(figure[1] ?? figure[2]),
      line: line === undefined ? undefined : Number(line),
    });
  }
  return sorted(
    out.filter((i) => i.figure > limitOf(i.rule, i.path)),
    (a, b) => b.figure - a.figure,
  );
}

const git = (root: string, args: string[], env: Record<string, string> = {}): string =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    env: { ...process.env, ...env },
  });

/** The code files the limits cover: those git tracks, whatever ignores them, and new ones it doesn't ignore. */
function codeFiles(root: string): string[] {
  const files = git(root, ['ls-files', '-coz', '--exclude-standard', '--', ...KINDS]).split('\0');
  return [...new Set(files)].filter((f) => f && existsSync(join(root, f)) && !matches(f, IGNORED));
}

/** Everything over a limit in `files`, measured with the limits above and nothing else. */
export function measure(root: string, files = codeFiles(root)): Item[] {
  // With no names, oxlint reads the whole folder.
  if (files.length === 0) throw new Error('git lists no code files');
  const dir = mkdtempSync(join(tmpdir(), 'limits-'));
  try {
    const config = join(dir, 'oxlintrc.json');
    const categories = { correctness: 'off' };
    writeFileSync(config, JSON.stringify({ plugins: [], categories, rules: LIMIT_RULES }));
    // `--config` turns nested configs off. Files named here are read even in
    // an ignored folder, and `--no-ignore` leaves the ignore files out.
    const args = ['--config', config, '--no-ignore', '--format', 'json', '--', ...files];
    const oxlint = join(root, 'node_modules/.bin/oxlint');
    const run = spawnSync(oxlint, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (run.error) throw run.error;
    return parseReport(run.stdout, files.length);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** How the measured code differs from the recorded: what's over its ceiling, new, or fallen and not recorded. */
export function check(recorded: Baseline, measured: readonly Item[]): string[] {
  const problems: string[] = [];
  for (const path of sorted(new Set([...recorded.keys(), ...measured.map((m) => m.path)]))) {
    for (const rule of RULES) {
      const items = measured.filter((m) => m.path === path && m.rule === rule);
      const now = items.map((m) => m.figure);
      const was = recorded.get(path)?.[rule] ?? [];
      const top = was.map((n) => ceiling(rule, n));
      const say = (what: string): number =>
        problems.push(
          `${path}: ${rule} ${what} (limit ${limitOf(rule, path)}, measured ${items.map((m) => `${m.figure} at line ${m.line}`).join(', ') || 'none over it'}, recorded ${was.join(', ') || 'none'}, ceiling ${top.join(', ') || 'none'})`,
        );
      if (now.length > was.length || now.some((n, i) => n > (top[i] ?? 0)))
        say('is over the limit or the ceiling: split it, or record it with `pnpm limits --record`');
      else if (now.length < was.length || now.some((n, i) => n <= (was[i] ?? 0) * 0.95))
        say('has fallen: record it with `pnpm limits --record`');
    }
  }
  return problems;
}

/**
 * The baseline to write: the measured figures, except that one within its
 * ceiling never raises the one recorded in `before`. Reasons come from `now`,
 * the list as it is. `renames` maps a file's new path to its old one.
 */
export function record(
  before: Baseline,
  now: Baseline,
  measured: readonly Item[],
  renames: ReadonlyMap<string, string> = new Map(),
): Baseline {
  const out: Baseline = new Map();
  for (const path of new Set(measured.map((m) => m.path))) {
    const old = renames.get(path) ?? path;
    const entry: Entry = {};
    for (const rule of RULES) {
      const found = measured.filter((m) => m.path === path && m.rule === rule);
      const figures = found.map(({ figure }, i) => {
        const was = before.get(old)?.[rule]?.[i];
        return was !== undefined && figure <= ceiling(rule, was) ? Math.min(was, figure) : figure;
      });
      if (figures.length > 0) entry[rule] = figures;
    }
    const reason = (now.get(path) ?? now.get(old))?.reason;
    if (reason !== undefined) entry.reason = reason;
    out.set(path, entry);
  }
  return out;
}

const packageOf = (path: string): string => /^packages\/[^/]+|^[^/]+/.exec(path)?.[0] ?? path;

/** For each package and rule: how many items are listed, how far they are over the limit in total, and the largest. */
export function totals(
  baseline: Baseline,
): Map<string, { items: number; over: number; max: number }> {
  const out = new Map<string, { items: number; over: number; max: number }>();
  for (const [path, entry] of baseline)
    for (const rule of RULES)
      for (const n of entry[rule] ?? []) {
        const key = `${packageOf(path)} ${rule}`;
        const t = out.get(key) ?? { items: 0, over: 0, max: 0 };
        out.set(key, {
          items: t.items + 1,
          // A base's figure may be within a limit raised since.
          over: t.over + Math.max(0, n - limitOf(rule, path)),
          max: Math.max(t.max, n),
        });
      }
  return out;
}

/** The packages and rules whose total over the limit or largest figure rose. */
export function growth(before: Baseline, now: Baseline): string[] {
  const was = totals(before);
  return [...totals(now)].flatMap(([key, t]) => {
    const old = was.get(key) ?? { over: 0, max: 0 };
    return t.over > old.over || t.max > old.max
      ? [
          `${key}: ${t.over} over the limit in total (was ${old.over}), largest ${t.max} (was ${old.max || 'none'})`,
        ]
      : [];
  });
}

/**
 * The places in `text` that disable one of the four rules, or name no rule and
 * so disable every one. It reads any text of that form, in a string too.
 */
export function disables(text: string): string[] {
  const starts = /(\/\*\s*)?(?:ox|es)lint-disable(?:-next-line|-line)?/g;
  return [...text.matchAll(starts)].flatMap((m) => {
    const rest = text.slice(m.index + m[0].length).split(m[1] ? '*/' : '\n')[0] ?? '';
    const rules = rest.replace(/--[\s\S]*/, '');
    return !/\w/.test(rules) || RULES.some((r) => new RegExp(`\\b${r}(?![\\w-])`).test(rules))
      ? [m[0] + rest]
      : [];
  });
}

const START =
  '    // Generated by `pnpm limits --record` (ADR 0032): the limits, then the listed files.\n';
const END = '    // End of the generated part.\n';

/** `.oxlintrc.json` with its generated part written for `baseline`. */
export function lintConfig(text: string, baseline: Baseline): string {
  const [head, rest = ''] = text.split(START);
  const tail = rest.split(END)[1];
  if (tail === undefined) throw new Error(`${LINT_CONFIG} has lost its generated part`);
  const listed = RULES.flatMap((rule) => {
    const files = [...baseline].filter(([, e]) => e[rule]).map(([path]) => path);
    return files.length > 0 ? [{ files: sorted(files), rules: off([rule]) }] : [];
  });
  const blocks = [...OVERRIDES, ...listed].map((o) => JSON.stringify(o)).join(',\n');
  return `${head}${START}${blocks}\n${END}${tail}`;
}

/** The baseline recorded at `ref`, or `undefined` if it has none. */
const baselineAt = (root: string, ref: string): Baseline | undefined =>
  git(root, ['ls-tree', ref, '--', BASELINE]) === ''
    ? undefined
    : parseBaseline(git(root, ['show', `${ref}:${BASELINE}`]));

/** New path to old, for the files renamed since `ref`, staged or not. */
function renamed(root: string, ref: string): Map<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'limits-'));
  try {
    // A copy of the index, with everything staged.
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    const index = git(root, ['rev-parse', '--git-path', 'index']).trim();
    copyFileSync(resolve(root, index), env.GIT_INDEX_FILE);
    git(root, ['-c', 'core.safecrlf=false', 'add', '-A'], env);
    const args = ['diff', '--cached', '-M', '--diff-filter=R', '--name-status', ref];
    const lines = git(root, args, env).split('\n');
    return new Map(
      lines.flatMap((line) => {
        const [, from, to] = line.split('\t');
        return from && to ? [[to, from] as const] : [];
      }),
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** Where the branch left main: the base when none is given. */
const leftMain = (root: string): string => git(root, ['merge-base', 'origin/main', 'HEAD']).trim();

const say = (text: string): void => {
  console.log(text);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `${text}\n`);
};

function report(problems: string[], help: string): void {
  if (problems.length === 0) return;
  say(`\n${problems.map((p) => `- ❌ ${p}`).join('\n')}\n\n${help}`);
  console.error(`::error title=Limits::${problems.length} problem(s). See the job summary.`);
  process.exitCode = 1;
}

/** Text without what oxfmt may change in the config: whitespace and trailing commas. */
const bare = (text: string): string => text.replace(/\s|,(?=\s*[\]}])/g, '');

function checkTree(root: string): void {
  const read = (path: string): string => readFileSync(join(root, path), 'utf8');
  const baseline = parseBaseline(read(BASELINE));
  const files = codeFiles(root);
  const problems = [...within(baseline), ...check(baseline, measure(root, files))];
  const config = read(LINT_CONFIG);
  if (bare(lintConfig(config, baseline)) !== bare(config))
    problems.push(`${LINT_CONFIG}'s generated part is out of date: run \`pnpm limits --record\``);
  for (const path of files)
    for (const found of disables(read(path)))
      problems.push(`${path}: \`${found.trim()}\` disables a limit, or every rule`);
  say(
    '## Size and complexity limits\n\n| Listed over a limit | Items | Largest |\n| --- | --- | --- |',
  );
  for (const [key, t] of totals(baseline)) say(`| ${key} | ${t.items} | ${t.max} |`);
  report(
    problems,
    'What the limits are and what to do is in CONTRIBUTING.md, "Rules worth knowing".',
  );
}

function checkGrowth(root: string, ref: string): void {
  const env = process.env;
  say('## Growth against the base\n');
  if (env['SYNC'] === 'true') {
    say('A sync of `main`, clean or resolved with `sync-resolved`: nothing is compared.');
    return;
  }
  if (env['EVENT_ACTION'] === 'labeled' && env['EVENT_LABEL'] === RAISED_LABEL) {
    say(`The \`${RAISED_LABEL}\` label was added in this event: nothing is compared.`);
    return;
  }
  const own = git(root, ['diff', '--name-only', ref, 'HEAD', '--', 'scripts/limits']).split('\n');
  const before = baselineAt(root, ref);
  if (!before) {
    say(`${ref} has no ${BASELINE}: these are the first figures.`);
    return;
  }
  const now = parseBaseline(readFileSync(join(root, BASELINE), 'utf8'));
  const problems = [
    ...within(now),
    ...growth(before, now),
    ...own.filter((f) => f && f !== BASELINE).map((f) => `${f} changed`),
  ];
  if (problems.length === 0) say('No package has more over a limit than before.');
  report(problems, `This needs the maintainer's \`${RAISED_LABEL}\` label, added last.`);
}

function recordTree(root: string, ref: string): void {
  const now = parseBaseline(readFileSync(join(root, BASELINE), 'utf8'));
  const before = baselineAt(root, ref) ?? new Map<string, Entry>();
  const next = record(before, now, measure(root), renamed(root, ref));
  writeFileSync(join(root, BASELINE), formatBaseline(next));
  const config = join(root, LINT_CONFIG);
  writeFileSync(config, lintConfig(readFileSync(config, 'utf8'), next));
  execFileSync(join(root, 'node_modules/.bin/oxfmt'), [LINT_CONFIG], { cwd: root });
}

function main(root: string, args: string[]): void {
  const [mode, ref] = args;
  if (!mode?.startsWith('--')) checkTree(root);
  else if (mode === '--record') recordTree(root, ref ?? leftMain(root));
  else if (mode === '--growth') checkGrowth(root, ref ?? leftMain(root));
  else throw new Error(`unknown option ${mode}: use --record or --growth with a base, or nothing`);
}

if (import.meta.main) main(process.cwd(), process.argv.slice(2));
