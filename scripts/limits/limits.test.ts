import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  type Baseline,
  type Entry,
  type Item,
  ceiling,
  check,
  disables,
  formatBaseline,
  growth,
  limitOf,
  lintConfig,
  measure,
  parseBaseline,
  parseReport,
  record,
  within,
} from './limits.ts';

const ROOT = join(import.meta.dirname, '../..');
const SCRIPT = join(import.meta.dirname, 'limits.ts');
const BASELINE = 'scripts/limits/baseline.json';
const CONFIG = '.oxlintrc.json';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true });
});

const git = (root: string, ...args: string[]): void => {
  const user = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  execFileSync('git', [...user, '-c', 'core.autocrlf=false', ...args], { cwd: root });
};

/** A repo holding `files`, staged, with this repo's tools. Removed after the tests. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'limits-test-'));
  dirs.push(root);
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'));
  plant(root, files);
  git(root, 'init', '-q');
  git(root, 'add', '-Af');
  return root;
}
const commit = (root: string): void => {
  git(root, 'add', '-Af');
  git(root, 'commit', '-qm', 'x', '--allow-empty');
};

function plant(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const lines = (n: number): string => 's += 1;\n'.repeat(n);
/** A function of `n` code lines, with blank and comment lines that don't count. */
const long = (n: number): string => `function long(s) {\n\n// a comment\n${lines(n - 2)}}\n`;
const branchy = (n: number): string =>
  `function branchy(a) {\n${'if (a) a = 1;\n'.repeat(n - 1)}}\n`;
const nested = (n: number): string =>
  `function deep(a) {\n${'if (a) {\n'.repeat(n)}${'}\n'.repeat(n)}}\n`;

const list = (entries: Record<string, Entry>): Baseline => new Map(Object.entries(entries));
const items = (path: string, rule: Item['rule'], ...figures: number[]): Item[] =>
  figures.map((figure) => ({ path, rule, figure, line: 1 }));
const BUS = 'packages/bus/src/a.ts';

/** What the limits find in `files`. */
const found = (files: Record<string, string>): string[] => {
  const out = measure(tree(files)).map((i) => `${i.path} ${i.rule} ${i.figure}`);
  out.sort();
  return out;
};
const moved = (path: string): Baseline => list({ [path]: { 'max-lines-per-function': [394] } });
const pieces = (...n: number[]): Baseline => list({ [BUS]: { 'max-lines-per-function': n } });
/** A baseline with one long file. */
const over = (n: number): string => `{"${BUS}":{"max-lines":[${n}]}}`;
/** Runs the script in `root`. */
const limits = (
  root: string,
  args: string[],
  env: Record<string, string> = {},
): { status: number | null; out: string } => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env['PATH'], ...env },
  });
  return { status: r.status, out: r.stdout + r.stderr };
};
/** Runs `--growth` in a repo whose last commit is `pr` on top of `base`. */
const run = (
  base: Record<string, string>,
  pr: Record<string, string>,
  env: Record<string, string> = {},
): { status: number | null; out: string } => {
  const root = tree({ 'README.md': '', ...base });
  commit(root);
  plant(root, pr);
  commit(root);
  return limits(root, ['--growth', 'HEAD^1'], env);
};
/** A repo as this one is set up, holding `files`, with its list recorded and committed. */
const recorded = (files: Record<string, string>): string => {
  const config = readFileSync(join(ROOT, CONFIG), 'utf8');
  const root = tree({ ...files, [CONFIG]: config, [BASELINE]: '{}' });
  commit(root);
  expect(limits(root, ['--record', 'HEAD']).status).toBe(0);
  commit(root);
  return root;
};
const listOf = (root: string): string => readFileSync(join(root, BASELINE), 'utf8');
const label = (name: string, action = 'labeled'): Record<string, string> => ({
  EVENT_ACTION: action,
  EVENT_LABEL: name,
});

describe('measure: oxlint with the limits', () => {
  it('reports each rule over its limit and nothing at it', () => {
    expect(
      found({
        'at.js': `let s;\n${lines(499)}`,
        'lines.js': `let s;\n${lines(500)}`,
        'functions.js': `${long(200)}${long(201)}`,
        'iife.js': `(function () {\nlet s;\n${lines(200)}})();\n`,
        'complexity.js': `${branchy(20)}${branchy(21)}`,
        'depth.js': `${nested(4)}${nested(5)}`,
      }),
    ).toEqual([
      'complexity.js complexity 21',
      'depth.js max-depth 5',
      'functions.js max-lines-per-function 201',
      'iife.js max-lines-per-function 203',
      'lines.js max-lines 501',
    ]);
  });

  it('counts a switch once', () => {
    const cases = Array.from({ length: 30 }, (_, i) => `case ${i}: return 1;\n`).join('');
    expect(found({ 'a.js': `function f(a) {\nswitch (a) {\n${cases}}\n}\n` })).toEqual([]);
  });

  it('leaves out the diagrams\u2019 scripts, the fence app and the codemods\u2019 fixtures', () => {
    const text = branchy(30);
    expect(
      found({
        'a.js': 's += 1;\n',
        'docs/diagrams/externalize.mjs': text,
        'docs/diagrams/viewer-1.js': text,
        'docs/diagrams/anchors.js': text,
        'scripts/docs/fence-app/a.js': text,
        'packages/cli/src/migrate/0.2/fixtures/a.js': text,
      }),
    ).toEqual(['docs/diagrams/anchors.js complexity 30']);
  });

  it('gives tests and fixtures 800 lines, and tests no function limit', () => {
    expect(
      found({
        'a.test.js': `let s;\n${lines(799)}`,
        'b.spec.js': `let s;\n${lines(800)}`,
        'c.bench.js': long(300),
        'src/__fixtures__/f.js': `${lines(400)}${long(300)}`,
        'packages/bus/test/engine-conformance.ts': long(300),
        'docs/investigations/x/old.js': `${lines(900)}${branchy(40)}`,
      }),
    ).toEqual(['b.spec.js max-lines 801', 'src/__fixtures__/f.js max-lines-per-function 300']);
  });

  it("isn't loosened by the lint config or a nested one", () => {
    const loose = JSON.stringify({ rules: { complexity: 'off' }, ignorePatterns: ['**'] });
    expect(
      found({ '.oxlintrc.json': loose, 'a/.oxlintrc.json': loose, 'a/b.js': branchy(30) }),
    ).toEqual(['a/b.js complexity 30']);
  });

  it('reads code whatever its folder, name or ignore file', () => {
    const text = branchy(30);
    expect(
      found({
        '.gitignore': 'a.js',
        '.eslintignore': 'b.js',
        'a.js': text,
        'b.js': text,
        '.hidden/c.js': text,
        'coverage/d.js': text,
        'dist/e.js': text,
        'src/docs/investigations/f.js': text,
        'src/scripts/docs/fence-app/g.js': text,
      }),
    ).toHaveLength(7);
    expect(() => measure(tree({ 'a.js': '', 'b.min.js': text }))).toThrow('all 2 files');
    expect(() => measure(tree({ 'a.js': '', 'b-min.js': text }))).toThrow('all 2 files');
    expect(() => measure(tree({ 'a.js': '', 'b.TS': text }))).toThrow('all 2 files');
  });

  it('throws on a file it cannot parse, on a message it cannot read and on no files', () => {
    expect(() => measure(tree({ 'a.js': 'const = ;' }))).toThrow('unexpected report');
    expect(() => measure(tree({ 'a.md': '' }))).toThrow('no code files');
    const odd = { code: 'eslint(complexity)', message: 'reworded', filename: 'a.js' };
    expect(() =>
      parseReport(JSON.stringify({ number_of_files: 1, diagnostics: [odd] }), 1),
    ).toThrow('unexpected report');
  });
});

describe('check: at or under the ceiling', () => {
  it('leaves 5% for lines, 2 for complexity and nothing for depth', () => {
    expect(ceiling('max-lines', 1626)).toBe(1707);
    expect(ceiling('complexity', 50)).toBe(52);
    expect(ceiling('max-depth', 5)).toBe(5);
  });

  it('passes at the ceiling and fails above it', () => {
    const was = list({ [BUS]: { 'max-lines': [1000], complexity: [30, 25] } });
    const now = (n: number, c: number): Item[] => [
      ...items(BUS, 'max-lines', n),
      ...items(BUS, 'complexity', 30, c),
    ];
    expect(check(was, now(1050, 27))).toEqual([]);
    expect(check(was, now(1051, 27))).toEqual([expect.stringContaining('1051 at line 1')]);
    expect(check(was, now(1050, 28))).toEqual([expect.stringContaining('complexity is over')]);
  });

  it('fails on a new item, in a listed file and in an unlisted one', () => {
    const was = list({ [BUS]: { complexity: [30] } });
    expect(check(was, items(BUS, 'complexity', 30, 21))).toHaveLength(1);
    expect(
      check(was, [...items(BUS, 'complexity', 30), ...items('a.ts', 'max-lines', 501)]),
    ).toEqual([expect.stringContaining('a.ts: max-lines is over')]);
  });

  it('asks for a new record when a figure falls 5% or comes within the limit', () => {
    const was = list({ [BUS]: { 'max-lines': [1000] } });
    expect(check(was, items(BUS, 'max-lines', 951))).toEqual([]);
    expect(check(was, items(BUS, 'max-lines', 950))).toEqual([
      expect.stringContaining('has fallen'),
    ]);
    expect(check(was, [])).toEqual([expect.stringContaining('none over it')]);
  });
});

describe('record', () => {
  it('keeps a recorded figure that was passed inside its room, and lowers one that fell', () => {
    const was = list({ [BUS]: { 'max-lines': [1000], complexity: [30], reason: 'why' } });
    const now = [...items(BUS, 'max-lines', 1040), ...items(BUS, 'complexity', 28)];
    expect(record(was, was, now).get(BUS)).toEqual({
      'max-lines': [1000],
      complexity: [28],
      reason: 'why',
    });
  });

  it('writes a figure above its ceiling and a new item as measured', () => {
    const was = list({ [BUS]: { complexity: [30] } });
    expect(record(was, was, items(BUS, 'complexity', 33, 21)).get(BUS)).toEqual({
      complexity: [33, 21],
    });
  });

  it('takes figures from the base, not from the list as edited', () => {
    const edited = list({ [BUS]: { 'max-lines': [960], reason: 'why' } });
    const base = list({ [BUS]: { 'max-lines': [1100] } });
    expect(record(base, edited, items(BUS, 'max-lines', 1000))).toEqual(
      list({ [BUS]: { 'max-lines': [1000], reason: 'why' } }),
    );
  });

  it('writes a baseline that reads back the same, one line per file, sorted', () => {
    const b = list({
      'b.ts': { complexity: [30, 22] },
      'a.ts': { 'max-lines': [501], reason: 'x' },
    });
    const text = formatBaseline(b);
    expect(text.split('\n')).toHaveLength(5);
    expect(text.indexOf('a.ts')).toBeLessThan(text.indexOf('b.ts'));
    expect(parseBaseline(text)).toEqual(b);
    expect(() => parseBaseline('{"a.ts":{"max-line":[1]}}')).toThrow('max-line');
  });

  it('refuses a figure that isn\u2019t over its limit', () => {
    const at = (path: string, entry: Entry): number => within(list({ [path]: entry })).length;
    expect(at(BUS, { 'max-lines': [501] })).toBe(0);
    expect(at(BUS, { 'max-lines': [600, 500] })).toBe(1);
    expect(at('a.test.ts', { 'max-lines': [800] })).toBe(1);
    expect(at('a.test.ts', { 'max-lines-per-function': [900] })).toBe(1);
    expect(growth(list({ [BUS]: { 'max-lines': [480] } }), new Map())).toEqual([]);
    const credit = list({
      [BUS]: { 'max-lines': [480] },
      'packages/bus/b.ts': { 'max-lines': [520] },
    });
    expect(growth(new Map(), credit)).toEqual([expect.stringContaining('20 over')]);
    expect(run({ [BASELINE]: over(600) }, { [BASELINE]: over(500) }).status).toBe(1);
  });
});

describe('growth: per package and rule', () => {
  const was = list({ [BUS]: { 'max-lines-per-function': [394] } });

  it('passes a split whose pieces are over the limit by less in total', () => {
    const now = { [BUS]: { 'max-lines-per-function': [260, 250] } };
    expect(growth(was, list(now))).toEqual([]);
  });

  it('passes a file moved whole inside its package, and fails it in another', () => {
    expect(growth(was, moved('packages/bus/src/b.ts'))).toEqual([]);
    expect(growth(was, moved('packages/dom/src/b.ts'))).toEqual([
      expect.stringContaining('packages/dom max-lines-per-function'),
    ]);
  });

  it('fails when the total rises and when only the largest does', () => {
    expect(growth(was, pieces(394, 201))).toHaveLength(1);
    expect(growth(pieces(300, 300), pieces(390))).toEqual([expect.stringContaining('largest 390')]);
  });

  it('counts a long test from 800 lines', () => {
    expect(limitOf('max-lines', 'packages/bus/src/a.test.ts')).toBe(800);
    expect(limitOf('max-lines', 'packages/bus/src/__fixtures__/a.ts')).toBe(800);
    expect(limitOf('max-lines', BUS)).toBe(500);
  });
});

describe('disable comments', () => {
  // Put together here, so the check doesn't find them in this file.
  const [ox, es] = ['oxlint', 'eslint'].map((tool) => `${tool}-disable`);

  it.each([
    `// ${ox}-next-line complexity -- why`,
    `// ${es}-line no-console, max-lines-per-function`,
    `/* ${ox} eslint/max-lines */`,
    `/* ${es}\n max-depth */`,
    `/*${ox} @eslint/max-depth*/`,
    `// ${ox}-next-line`,
    `/* ${es} -- every rule */`,
    `/* ${ox} , */`,
  ])('finds %j', (comment) => {
    expect(disables(`const a = 1;\n${comment}\nconst b = 1;\n`)).toHaveLength(1);
  });

  it.each([
    `// ${ox}-next-line no-await-in-loop -- complexity is fine here`,
    `/* ${ox} no-await-in-loop */`,
    '/* oxlint-enable complexity */',
  ])('leaves %j', (comment) => {
    expect(disables(comment)).toEqual([]);
  });

  it('finds one after a string that reads like another', () => {
    const text = `const s = '// ${es} no-console -- '; /* ${ox} */`;
    expect(disables(text)).toEqual([`/* ${ox} `]);
  });

  it('covers every form that silences oxlint', () => {
    const files = Object.fromEntries(
      [
        `// ${ox}-next-line`,
        `// ${es}-next-line complexity`,
        `/* ${ox} eslint/complexity */`,
        `/* ${ox} , */`,
      ].map((c, i) => [`${i}.js`, `${c}\n${branchy(30)}`]),
    );
    expect(measure(tree({ ...files, 'z.js': branchy(30) })).map((i) => i.path)).toEqual(['z.js']);
    expect(Object.values(files).every((text) => disables(text).length === 1)).toBe(true);
  });
});

describe('the lint config', () => {
  it('turns each rule off for its listed files only, after the limits', () => {
    const text = readFileSync(join(ROOT, '.oxlintrc.json'), 'utf8');
    const config = lintConfig(text, list({ 'z.ts': { complexity: [21] } }));
    expect(config).toContain('{"files":["z.ts"],"rules":{"complexity":"off"}}');
    expect(config.indexOf('z.ts')).toBeGreaterThan(config.indexOf('"max":800'));
    expect(config).not.toContain('broker.ts');
    expect(() => lintConfig('{}', new Map())).toThrow('generated part');
  });
});

describe('the check and --record, on a repo', () => {
  const file = 'packages/bus/src/a.js';
  const files = { [file]: lines(600), 'b.js': 's += 1;\n' };

  it('passes what it recorded, and fails code over a limit that isn\u2019t listed', () => {
    const root = recorded(files);
    expect(listOf(root)).toBe(`{\n  "${file}": {"max-lines":[600]}\n}\n`);
    expect(readFileSync(join(root, CONFIG), 'utf8')).toContain(`"files": ["${file}"]`);
    expect(limits(root, []).status).toBe(0);
    plant(root, { 'c.js': lines(501) });
    const failed = limits(root, []);
    expect(failed.status).toBe(1);
    expect(failed.out).toContain('c.js: max-lines is over the limit');
  });

  it('fails when the lint config\u2019s generated part was edited, and --record writes it again', () => {
    const root = recorded(files);
    const config = readFileSync(join(root, CONFIG), 'utf8');
    plant(root, { [CONFIG]: config.replace('"max": 20,', '"max": 99,') });
    const failed = limits(root, []);
    expect(failed.status).toBe(1);
    expect(failed.out).toContain('generated part is out of date');
    limits(root, ['--record', 'HEAD']);
    expect(readFileSync(join(root, CONFIG), 'utf8')).toBe(config);
  });

  it('fails on a figure at the limit, in the list or left from a lower limit, until --record', () => {
    const root = recorded({ ...files, 'c.js': lines(490) });
    const old = `{"${file}":{"max-lines":[600]},"c.js":{"max-lines":[490]}}`;
    plant(root, { [BASELINE]: old });
    commit(root);
    expect(limits(root, []).out).toContain('c.js: max-lines is recorded at or under');
    expect(limits(root, ['--record', 'HEAD']).status).toBe(0);
    expect(listOf(root)).not.toContain('c.js');
    expect(limits(root, []).status).toBe(0);
  });

  it('compares with where the branch left main when no base is named', () => {
    const root = recorded(files);
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    plant(root, { [file]: lines(700), [BASELINE]: over(700).replace(BUS, file) });
    commit(root);
    expect(limits(root, ['--growth']).out).toContain('200 over the limit in total (was 100)');
  });

  it('records against where the branch left main when no base is named', () => {
    const root = recorded(files);
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    plant(root, { [file]: lines(610), [BASELINE]: over(590).replace(BUS, file) });
    commit(root);
    expect(limits(root, ['--record']).status).toBe(0);
    expect(listOf(root)).toContain('a.js": {"max-lines":[600]}');
  });

  it('fails on a disable comment', () => {
    const root = recorded(files);
    plant(root, { 'b.js': `// ${['oxlint', 'disable'].join('-')}-next-line\ns += 1;\n` });
    const failed = limits(root, []);
    expect(failed.status).toBe(1);
    expect(failed.out).toContain('b.js: ');
  });

  it('writes the measured figures over ones lowered by hand, in a listed file and a new one', () => {
    const root = recorded({ [file]: lines(1626) });
    const lowered = `{"${file}":{"max-lines":[1549]},"packages/bus/src/b.js":{"max-lines":[501]}}`;
    plant(root, { 'packages/bus/src/b.js': lines(525), [BASELINE]: lowered });
    limits(root, ['--record', 'HEAD']);
    expect(limits(root, []).status).toBe(0);
    expect(listOf(root)).toContain('a.js": {"max-lines":[1626]}');
    expect(listOf(root)).toContain('b.js": {"max-lines":[525]}');
  });

  it('passes a sync of main where a file fell, new code was listed, then the file used its room', () => {
    const root = recorded({ [file]: lines(1000) });
    git(root, 'branch', 'milestone');
    plant(root, { [file]: lines(900), 'packages/bus/src/b.js': lines(600) });
    expect(limits(root, ['--record', 'HEAD']).status).toBe(0);
    commit(root);
    plant(root, { [file]: lines(940) });
    commit(root);
    git(root, 'branch', 'work');
    git(root, 'checkout', '-q', 'milestone');
    git(root, 'merge', '-q', '--no-ff', '-m', 'sync', 'work');
    expect(listOf(root)).toContain('a.js": {"max-lines":[900]}');
    expect(limits(root, []).status).toBe(0);
    expect(limits(root, ['--growth', 'HEAD^1']).status).toBe(0);
  });

  it('carries the record and the reason of a file renamed and not staged', () => {
    const root = recorded(files);
    plant(root, { [BASELINE]: `{"${file}":{"max-lines":[600],"reason":"why"}}` });
    commit(root);
    renameSync(join(root, file), join(root, 'packages/bus/src/z.js'));
    plant(root, { 'packages/bus/src/z.js': lines(610) });
    limits(root, ['--record', 'HEAD']);
    expect(listOf(root)).toContain('z.js": {"max-lines":[600],"reason":"why"}');
    expect(limits(root, []).status).toBe(0);
  });
});

describe('--growth, on a pull request', () => {
  const grown = [{ [BASELINE]: over(600) }, { [BASELINE]: over(601) }] as const;

  it('passes figures that fell and fails ones that rose', () => {
    expect(run({ [BASELINE]: over(600) }, { [BASELINE]: over(550) }).status).toBe(0);
    const up = run(...grown);
    expect(up.status).toBe(1);
    expect(up.out).toContain('101 over the limit in total (was 100)');
  });

  it('counts the label only in the event that adds it', () => {
    expect(run(...grown, label('limits-raised')).status).toBe(0);
    expect(run(...grown, label('limits-raised', 'unlabeled')).status).toBe(1);
    expect(run(...grown, label('no-changeset')).status).toBe(1);
    expect(run(...grown, { EVENT_ACTION: 'synchronize' }).status).toBe(1);
  });

  it('skips a sync of main', () => {
    expect(run(...grown, { SYNC: 'true' }).status).toBe(0);
    expect(run(...grown, { SYNC: 'false' }).status).toBe(1);
  });

  it('needs the label for a change to the check, and passes the PR that adds it', () => {
    const script = { 'scripts/limits/limits.ts': '// changed' };
    const changed = run({ [BASELINE]: over(600) }, script);
    expect(changed.status).toBe(1);
    expect(changed.out).toContain('scripts/limits/limits.ts changed');
    expect(run({}, { ...script, [BASELINE]: over(600) }).status).toBe(0);
  });

  it('fails when the baseline is gone', () => {
    const gone = run({ [BASELINE]: over(600) }, { [BASELINE]: '' });
    expect(gone.status).toBe(1);
  });
});
