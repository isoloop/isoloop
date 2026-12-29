import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  bumpOf,
  changedJs,
  documented,
  isSource,
  normaliseJs,
  removedNames,
  requirements,
  unannouncedJs,
} from './api-check.ts';

describe('removedNames (docs:check item 5)', () => {
  it('reports a name gone from every package, not one that moved', () => {
    const before = new Map([
      ['@x/a', new Set(['oldName', 'moved'])],
      ['@x/b', new Set(['kept'])],
    ]);
    const now = new Map([
      ['@x/a', new Set(['newName'])],
      ['@x/b', new Set(['kept', 'moved'])],
    ]);
    expect([...removedNames(before, now)]).toEqual(['oldName']);
  });
});

describe('isSource', () => {
  it("is a package's source, its hand-written types and its package.json, not its tests", () => {
    expect(isSource('packages/host/src/kernel/kernel.ts')).toBe(true);
    expect(isSource('packages/vite/client.d.ts')).toBe(true);
    expect(isSource('packages/vite/package.json')).toBe(true);
    expect(isSource('packages/vite/src/__fixtures__/app/package.json')).toBe(true);
    expect(isSource('packages/vite/tsdown.config.ts')).toBe(false);
    expect(isSource('packages/host/src/kernel/kernel.test.ts')).toBe(false);
    expect(isSource('packages/host/README.md')).toBe(false);
    expect(isSource('')).toBe(false);
  });
});

describe('bumpOf', () => {
  const bumped = new Map([
    ['@x/a', 'patch'],
    ['@x/b', 'minor'],
  ]);
  it("is the package's own bump, or for a package that is gone the strongest of any", () => {
    expect(bumpOf(bumped, { name: '@x/a', gone: false })).toBe('patch');
    expect(bumpOf(bumped, { name: '@x/c', gone: false })).toBeUndefined();
    expect(bumpOf(bumped, { name: '@x/c', gone: true })).toBe('minor');
    expect(bumpOf(new Map(), { name: '@x/c', gone: true })).toBeUndefined();
  });
});

const js = (files: Record<string, string>): Map<string, string> => new Map(Object.entries(files));

describe('the JS notice', () => {
  it("ignores tsdown's module comments and chunk hashes", () => {
    const before = '// src/kernel.ts\nconst a = 1;\nimport { b } from "./records-qo23ZEsQ.js";\n';
    const moved =
      '// src/kernel/kernel.ts\nconst a = 1;\n// ../protocol/dist/index.js\nimport { b } from "./records-Ab_cd-12.js";\n';
    expect(normaliseJs(moved)).toBe(normaliseJs(before));
    expect(normaliseJs('const a = 2;\n')).not.toBe(normaliseJs('const a = 1;\n'));
  });

  it('lists the packages whose JS changed with no changeset bumping them', () => {
    const before = new Map([
      ['@x/a', js({ 'index.js': 'one' })],
      ['@x/b', js({ 'index.js': 'one' })],
      ['@x/c', js({ 'index.js': 'one' })],
    ]);
    const now = new Map([
      ['@x/a', js({ 'index.js': 'two', 'extra.js': 'new' })],
      ['@x/b', js({ 'index.js': 'two' })],
      ['@x/c', js({ 'index.js': 'one' })],
    ]);
    expect(changedJs(js({ 'a.js': '1' }), js({ 'a.js': '1' }))).toEqual([]);
    expect(unannouncedJs(before, now, new Map([['@x/b', 'patch']]))).toEqual([
      { name: '@x/a', files: ['extra.js', 'index.js'] },
    ]);
  });
});

describe('requirements', () => {
  type Input = Parameters<typeof requirements>[0];
  const met: Input = {
    level: 'minor',
    documented: true,
    impact: { ok: true, value: 'update needed' },
    sync: false,
  };
  const ask = (over: Partial<Input>) => requirements({ ...met, ...over });
  it('asks for a bump of at least minor', () => {
    expect(ask({})).toEqual({ okBump: true, okDocs: true, okImpact: true });
    expect(ask({ level: 'major' }).okBump).toBe(true);
    expect(ask({ level: 'patch' }).okBump).toBe(false);
    expect(ask({ level: undefined }).okBump).toBe(false);
  });
  it('asks for docs and a Site impact, and a sync for nothing', () => {
    const none: Partial<Input> = {
      level: undefined,
      documented: false,
      impact: { ok: true, value: 'none' },
    };
    expect(ask(none)).toEqual({ okBump: false, okDocs: false, okImpact: false });
    expect(ask({ ...none, sync: true })).toEqual({ okBump: true, okDocs: true, okImpact: true });
  });
});

const gitIn =
  (cwd: string) =>
  (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    });

describe('documented', () => {
  const root = mkdtempSync(join(tmpdir(), 'api-check-'));
  afterAll(() => rmSync(root, { recursive: true }));
  const git = gitIn(root);
  const commit = (files: Record<string, string>): void => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'x');
  };
  git('init', '-q');
  commit({ 'packages/a/client.d.ts': '\n', 'packages/a/src/index.ts': '\n', 'docs/x.md': '\n' });

  it.each([
    ['TSDoc in src', { 'packages/a/src/index.ts': '/** A. */\nexport type A = 1;\n' }, true],
    ['TSDoc in hand-written types', { 'packages/a/client.d.ts': '/** A. */\ntype A = 1;\n' }, true],
    ['a guide', { 'docs/x.md': 'A.\n' }, true],
    ['code alone', { 'packages/a/src/index.ts': 'export type A = 2;\n' }, false],
    ["another package's TSDoc", { 'packages/b/src/index.ts': '/** B. */\n' }, false],
  ])('%s', (_, files, is) => {
    commit(files);
    expect(documented(root, 'HEAD~1', 'packages/a')).toBe(is);
  });
});

/** The script itself, in a repo whose one package has hand-written types, so that its build has nothing to do. */
describe('the check', () => {
  const root = mkdtempSync(join(tmpdir(), 'api-check-run-'));
  afterAll(() => rmSync(root, { recursive: true }));
  const repo = join(root, 'repo');
  const git = gitIn(repo);
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  write('bin/pnpm', '#!/bin/sh\n');
  chmodSync(join(root, 'bin/pnpm'), 0o755);
  mkdirSync(repo);
  git('init', '-q');

  type Side = { types: string; exports?: object };
  const commit = ({ types, exports = { '.': { types: './index.d.ts' } } }: Side): void => {
    write('repo/packages/a/package.json', JSON.stringify({ name: '@x/a', exports }));
    write('repo/packages/a/index.d.ts', types);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'x');
  };
  const run = (base: Side, pr: Side): { status: number | null; out: string } => {
    commit(base);
    commit(pr);
    const script = join(import.meta.dirname, 'api-check.ts');
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(root, 'bin')}:${process.env['PATH']}`,
        BASE_SHA: 'HEAD~1',
        PR_BODY: 'Site impact: none',
        GITHUB_STEP_SUMMARY: '',
        SYNC: '',
      },
    });
    return { status, out: stdout + stderr };
  };
  const good = { types: 'export type A = 1;\n' };
  const bad = { types: 'export type A = 1;\nexport declare const m: Missing;\n' };
  const unread = { ...good, exports: { '.': { types: { import: './index.d.ts' } } } };

  it.each<[string, Side, Side, number, string]>([
    ['passes a comment', good, { types: `// a\n${good.types}` }, 0, 'public API is unchanged.'],
    ['fails a change with no changeset', good, { types: 'export type A = 2;\n' }, 1, '`@x/a: A`'],
    ["fails errors in the PR's declarations", good, bad, 1, "❌ a/index.d.ts: Cannot find name 'M"],
    [
      'fails errors both sides have',
      bad,
      { types: `// a\n${bad.types}` },
      1,
      'built from this PR have errors',
    ],
    [
      'fails types the PR declares in another way',
      good,
      unread,
      1,
      "❌ @x/a: this check can't read",
    ],
    [
      "warns of errors in the base's",
      { types: `${good.types}/** @ts-ignore */\n` },
      good,
      0,
      'public API is unchanged, as far as it can be compared.',
    ],
    [
      "warns of a types file the base doesn't have, and compares the rest",
      { ...good, exports: { '.': { types: './nope.d.ts' } } },
      good,
      1,
      "- @x/a: nope.d.ts isn't there",
    ],
  ])('%s', { timeout: 60_000 }, (_, base, pr, status, text) => {
    const { status: is, out } = run(base, pr);
    expect(out).toContain(text);
    expect(is).toBe(status);
  });
});
