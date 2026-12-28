// CI: when a PR changes the public API of a published package, it also
// documents it (isoloop/web ADR 0004, decision 4). Builds every package on the
// PR and on its merge base, and compares what their entry points export
// (scripts/ci/api-surface.ts), and which packages and entry points there are.
// Every name is followed to the declaration it means, so files, chunks and
// private names don't count, and neither do comments, formatting, or
// `@internal` exports and members. Types written by hand, such as
// `@isoloop/vite/client`, are compared too. Errors in the PR's declarations fail
// it, since what TypeScript can't resolve can't be compared, and so do types that
// a package.json declares in a way it doesn't read. On the base both are a warning.
// A changed package needs (a) a changeset bumping it at least `minor`,
// (b) a change under docs/ or to its TSDoc, and (c) a "Site impact:"
// other than `none`. A package that is gone can't be in a changeset, so for it
// a `minor` for any package counts. The changed declarations go to the job summary.
//
// A sync of `main` into a milestone branch (scripts/ci/sync-check.ts, ADR 0029,
// decision 8) needs none of (a) to (c): each change in it passed this check on
// its own PR into `main`, and the changesets that came with them may already be
// consumed by a version PR there. With the maintainer's `sync-resolved` label,
// in the event that adds it, a sync with a resolved conflict is asked for
// nothing either, the resolution's own API changes included: the maintainer
// reads the resolution for them first. The workflow says so with SYNC=true, from
// `main`'s copy of the sync check. The declarations are still compared and
// listed, and a guide naming a removed export still fails it: that can come
// from the merge itself.
//
// It also compares the dist JS, without tsdown's `// src/<path>` comments.
// When a package's JS changed and no changeset in the PR bumps it, the summary
// says so: a notice, not a failure, since a refactor may change output on
// purpose. A move that keeps file names changes nothing there.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { checkRemovedNames } from '../docs/markdown.ts';
import type { SurfaceExport } from '../docs/read-surface.ts';
import { parseSiteImpact, type SiteImpact } from './site-impact-parse.ts';
import { prBody } from './site-impact.ts';

const sh = (cwd: string, cmd: string, args: string[]): string =>
  execFileSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 1 << 28,
  });

/** Dist JS without tsdown's module comments (`// src/<path>`, `// ../protocol/dist/index.js`) or chunk hashes. */
export function normaliseJs(text: string): string {
  return text
    .replace(/^\/\/ \S+\.(?:[cm]?[jt]sx?|json)$\n?/gm, '')
    .replace(/-[A-Za-z0-9_-]{8}(\.(?:d\.)?[mc]?[jt]s)/g, '-#$1');
}

/** The files of two builds of one package that differ once normalised (chunk hashes dropped from their names). */
export function changedJs(
  before: ReadonlyMap<string, string>,
  now: ReadonlyMap<string, string>,
): string[] {
  const files = new Set([...before.keys(), ...now.keys()]);
  const out = [...files].filter((n) => before.get(n) !== now.get(n));
  out.sort();
  return out;
}

/** Names some package exported before and no package exports now. */
export function removedNames(
  before: Map<string, Set<string>>,
  now: Map<string, Set<string>>,
): Set<string> {
  const out = new Set<string>();
  for (const names of before.values()) for (const n of names) out.add(n);
  for (const names of now.values()) for (const n of names) out.delete(n);
  return out;
}

/** The `name` and `private` fields of a package.json. */
function readPackage(file: string): { name: string; private: boolean } {
  const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const get = (k: string): unknown =>
    typeof pkg === 'object' && pkg !== null ? Reflect.get(pkg, k) : undefined;
  const name = get('name');
  return { name: typeof name === 'string' ? name : file, private: get('private') === true };
}

const mark = (ok: boolean): string => (ok ? '✅' : '❌');

/** Every guide's mentions of `names`, as docs:check item 5 problems. */
function guidesNaming(root: string, gone: Set<string>): { file: string; message: string }[] {
  if (gone.size === 0) return [];
  const dir = join(root, 'docs/guide');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => checkRemovedNames(`docs/guide/${f}`, readFileSync(join(dir, f), 'utf8'), gone));
}

function distFiles(dir: string, match: RegExp): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? distFiles(p, match) : match.test(name) ? [p] : [];
  });
}

/** Published package name → its directory under `packages/`. */
function published(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const dir of readdirSync(join(root, 'packages'))) {
    const pkgFile = join(root, 'packages', dir, 'package.json');
    if (!existsSync(pkgFile)) continue;
    const pkg = readPackage(pkgFile);
    if (!pkg.private) out.set(pkg.name, join(root, 'packages', dir));
  }
  return out;
}

/** Published package name → its dist JS by file, normalised (`normaliseJs`). */
function distJs(root: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const [name, dir] of published(root)) {
    const files = new Map<string, string>();
    for (const f of distFiles(join(dir, 'dist'), /\.[mc]?js$/)) {
      const key = normaliseJs(relative(join(dir, 'dist'), f));
      files.set(key, normaliseJs(readFileSync(f, 'utf8')));
    }
    out.set(name, files);
  }
  return out;
}

/** Packages whose dist JS changed with no changeset in the PR bumping them, and the files. */
export function unannouncedJs(
  before: ReadonlyMap<string, ReadonlyMap<string, string>>,
  now: ReadonlyMap<string, ReadonlyMap<string, string>>,
  bumped: ReadonlyMap<string, string>,
): { name: string; files: string[] }[] {
  return [...now]
    .filter(([name]) => !bumped.has(name))
    .map(([name, files]) => ({ name, files: changedJs(before.get(name) ?? new Map(), files) }))
    .filter((c) => c.files.length > 0);
}

function build(root: string): void {
  sh(root, 'pnpm', ['install', '--frozen-lockfile', '--prefer-offline']);
  sh(root, 'pnpm', ['-r', '--filter', './packages/*', 'build']);
}

/** Packages a changeset added in this PR bumps, with the strongest bump each. */
function bumps(root: string, base: string): Map<string, string> {
  const rank: Record<string, number> = { patch: 1, minor: 2, major: 3 };
  const out = new Map<string, string>();
  const files = sh(root, 'git', [
    'diff',
    '--name-only',
    '--diff-filter=AM',
    base,
    'HEAD',
    '--',
    '.changeset',
  ])
    .split('\n')
    .filter((f) => /\.md$/i.test(f) && !/README/i.test(f));
  for (const f of files) {
    const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(root, f), 'utf8'))?.[1] ?? '';
    for (const m of front.matchAll(
      /^\s*['"]?(@isoloop\/[\w-]+)['"]?\s*:\s*(patch|minor|major)\s*$/gm,
    )) {
      const [, name = '', level = ''] = m;
      if ((rank[level] ?? 0) > (rank[out.get(name) ?? ''] ?? 0)) out.set(name, level);
    }
  }
  return out;
}

/** True when the PR touches docs/ or adds TSDoc lines in the package's src/ or its hand-written types. */
export function documented(root: string, base: string, pkgDir: string | undefined): boolean {
  const changed = sh(root, 'git', ['diff', '--name-only', base, 'HEAD']).split('\n');
  if (changed.some((f) => f.startsWith('docs/'))) return true;
  if (pkgDir === undefined) return false;
  const diff = sh(root, 'git', [
    'diff',
    '-U0',
    base,
    'HEAD',
    '--',
    `${pkgDir}/src`,
    `:(glob)${pkgDir}/*.d.ts`,
  ]);
  return diff.split('\n').some((l) => /^\+(?!\+\+)\s*(\/\*\*|\*(?!\/))/.test(l));
}

export interface Requirement {
  okBump: boolean;
  okDocs: boolean;
  okImpact: boolean;
}

/**
 * What a package whose declarations changed needs: a changeset bumping it at
 * least `minor` (`bumpOf`: any package's, when it is gone), docs, and a Site
 * impact other than `none`. A sync of `main` needs none of them.
 */
export function requirements(input: {
  level: string | undefined;
  documented: boolean;
  impact: SiteImpact;
  sync: boolean;
}): Requirement {
  if (input.sync) return { okBump: true, okDocs: true, okImpact: true };
  return {
    okBump: input.level === 'minor' || input.level === 'major',
    okDocs: input.documented,
    okImpact: input.impact.ok && input.impact.value !== 'none',
  };
}

/** Whether a file under `packages/` can change what its package publishes: its source, types written by hand, or the entry points in its package.json. */
export const isSource = (file: string): boolean =>
  /^packages\/[^/]+\/(?:src\/|[^/]+\.d\.ts$|package\.json$)/.test(file) &&
  !/\.(test|spec|browser\.test)\.[jt]sx?$/.test(file);

/** The changeset bump that counts for a package. One that is gone can't be in a changeset. The packages share one version (a fixed group), so the strongest bump of any counts. */
export function bumpOf(
  bumped: ReadonlyMap<string, string>,
  pkg: { name: string; gone: boolean },
): string | undefined {
  if (!pkg.gone) return bumped.get(pkg.name);
  return ['major', 'minor', 'patch'].find((level) => [...bumped.values()].includes(level));
}

type Say = (text: string) => void;

/** The JS notice (ADR 0021, decision 8): output that changed with no changeset. */
function sayQuiet(say: Say, quiet: ReturnType<typeof unannouncedJs>): void {
  if (quiet.length === 0) return;
  say('\n### Changed output without a changeset\n');
  say(
    "The dist JS of these packages changed beyond tsdown's source-path comments, and no changeset in this PR bumps them. A refactor may do that on purpose; a change users can see needs a changeset.\n",
  );
  for (const q of quiet) say(`- \`${q.name}\`: ${q.files.map((f) => `\`${f}\``).join(', ')}`);
  console.log(
    `::notice title=API check::dist JS changed without a changeset: ${quiet.map((q) => q.name).join(', ')}`,
  );
}

/** The errors in a side's declarations. The PR's own fail the check: what TypeScript can't resolve can't be compared. */
function sayErrors(say: Say, errors: readonly string[], side: 'this PR' | 'the base'): boolean {
  if (errors.length === 0) return false;
  say(`## API check: the declarations built from ${side} have errors\n`);
  say("What TypeScript can't resolve can't be compared, so a change there may be missing here.\n");
  for (const e of errors) say(`- ${side === 'this PR' ? '❌ ' : ''}${e}`);
  const level = side === 'this PR' ? 'error' : 'warning';
  console.log(
    `::${level} title=API check::The declarations built from ${side} have ${errors.length} error(s). See the job summary.`,
  );
  return true;
}

const unchanged = (partly: boolean): string =>
  `## API check\n\nThe public API is unchanged${partly ? ', as far as it can be compared' : ''}.`;

/** The guides that name a removed export. */
function sayStale(say: Say, stale: ReturnType<typeof guidesNaming>): void {
  if (stale.length === 0) return;
  say('\n### Guides that name a removed export\n');
  for (const p of stale) {
    say(`- ❌ \`${p.file}\`: ${p.message}`);
    console.error(`::error file=${p.file.replace(/:\d+$/, '')}::${p.message}`);
  }
}

async function main(): Promise<void> {
  const root = process.cwd();
  const summaryFile = process.env['GITHUB_STEP_SUMMARY'];
  const say: Say = (t) => {
    console.log(t);
    if (summaryFile) appendFileSync(summaryFile, `${t}\n`);
  };
  const baseRef = process.env['BASE_SHA'] ?? 'origin/main';
  const base = sh(root, 'git', ['merge-base', baseRef, 'HEAD']).trim();
  const touched = sh(root, 'git', ['diff', '--name-only', base, 'HEAD', '--', 'packages']);
  if (!touched.split('\n').some(isSource)) {
    say(
      '## API check\n\nNo package source, hand-written types or package.json changed: nothing to compare.',
    );
    return;
  }

  build(root);
  // Loaded here, since it needs TypeScript, which the build above installs: the
  // workflow has no install step of its own.
  const { changedPackages, namesOf, surfaces } = await import('./api-surface.ts');
  const names = (all: ReadonlyMap<string, readonly SurfaceExport[]>): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>();
    for (const [name, exports] of all) out.set(name, namesOf(exports));
    return out;
  };
  const { packages: head, errors } = surfaces(root);
  if (sayErrors(say, errors, 'this PR')) {
    process.exitCode = 1;
    return;
  }
  const headJs = distJs(root);
  const baseDir = mkdtempSync(join(tmpdir(), 'api-base-'));
  sh(root, 'git', ['worktree', 'add', '--detach', baseDir, base]);
  try {
    build(baseDir);
    const { packages: before, errors: baseErrors } = surfaces(baseDir);
    const partly = sayErrors(say, baseErrors, 'the base');
    const beforeJs = distJs(baseDir);
    const bumped = bumps(root, base);
    const dirs = new Map<string, string>();
    for (const dir of readdirSync(join(root, 'packages'))) {
      const f = join(root, 'packages', dir, 'package.json');
      if (existsSync(f)) dirs.set(readPackage(f).name, relative(root, join(root, 'packages', dir)));
    }

    const quiet = unannouncedJs(beforeJs, headJs, bumped);
    const changes = changedPackages(before, head);
    if (changes.length === 0) {
      say(unchanged(partly));
      sayQuiet(say, quiet);
      return;
    }

    // docs:check item 5 (M4c, decision 22): a guide naming a removed export.
    const gone = removedNames(names(before), names(head));
    const stale = guidesNaming(root, gone);

    const impact = parseSiteImpact(prBody());
    const sync = process.env['SYNC'] === 'true';
    let failed = false;
    say('## API check\n\nThe public API changed:');
    if (sync)
      say(
        '\nThis PR merges `main` into a milestone branch and nothing else: each change below passed this check on its PR into `main`, so it needs no changeset, docs or Site impact here.',
      );
    for (const c of changes) {
      const level = bumpOf(bumped, c);
      const okDocs = sync || documented(root, base, dirs.get(c.name));
      const { okBump, okImpact } = requirements({ level, documented: okDocs, impact, sync });
      failed ||= !okBump || !okDocs || !okImpact;
      say(`\n### \`${c.name}\`\n`);
      if (!sync) {
        say(
          `- ${mark(okBump)} a changeset bumping it at least \`minor\` (found: ${level ?? 'none'})`,
        );
        say(`- ${mark(okDocs)} a change under \`docs/\` or to its TSDoc`);
        say(
          `- ${mark(okImpact)} \`Site impact:\` other than \`none\` (found: ${impact.ok ? impact.value : 'missing or invalid'})`,
        );
      }
      say(`- changed: ${c.exports.map((e) => `\`${e}\``).join(', ')}`);
      say('\n```diff');
      for (const s of c.removed) say(`- ${s}`);
      for (const s of c.added) say(`+ ${s}`);
      say('```');
    }
    sayQuiet(say, quiet);
    failed ||= stale.length > 0;
    sayStale(say, stale);
    if (failed) {
      say("\nMark an export `@internal` in its TSDoc if it isn't meant to be public.");
      console.error(
        '::error title=API check::The public API changed without a minor changeset, docs, or a Site impact. See the job summary.',
      );
      process.exitCode = 1;
    }
  } finally {
    sh(root, 'git', ['worktree', 'remove', '--force', baseDir]);
  }
}

if (import.meta.main) await main();
