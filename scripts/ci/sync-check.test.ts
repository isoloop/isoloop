import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirements } from './api-check.ts';
import { cli, gitIn, syncCheck, type SyncInput, type SyncResult } from './sync-check.ts';

const BRANCH = 'milestone/m14-test';

let dir = '';
const git = (...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
const write = (file: string, text: string): void => writeFileSync(join(dir, file), text);
const commit = (file: string, text: string, message: string): string => {
  write(file, text);
  git('add', file);
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};
const head = (): string => git('rev-parse', 'HEAD');

/** A branch from `from`, checked out. */
const branch = (name: string, from: string): void => {
  git('checkout', '-q', '-b', name, from);
};

const API_BEFORE = 'export const a = 1;\n';
/** `main`'s change: a new export, the kind the API check reports. */
const API_AFTER = 'export const a = 1;\nexport declare function added(): void;\n';

let milestoneTip = '';
const check = (headSha: string, over: Partial<SyncInput> = {}) =>
  syncCheck(gitIn(dir), {
    baseRef: BRANCH,
    baseSha: milestoneTip,
    headSha,
    mainRef: 'main',
    ...over,
  });

/** A sync branch from the milestone's tip, with `main` merged in. */
const syncBranch = (name: string): void => {
  branch(name, BRANCH);
  git('merge', '-q', '--no-ff', '--no-edit', 'main');
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'sync-check-'));
  git('init', '-q', '-b', 'main');
  commit('api.ts', API_BEFORE, 'base');
  commit('notes.md', 'one\n', 'notes');
  branch(BRANCH, 'main');
  milestoneTip = commit('milestone.ts', 'export const m = 1;\n', 'milestone work');
  git('checkout', '-q', 'main');
  commit('api.ts', API_AFTER, 'main changes the API');
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Not a sync, for a reason that names `why`. */
const notSync = (result: SyncResult, why: string): void => {
  expect(result.sync).toBe(false);
  expect(result.reason).toContain(why);
};

const NO_IMPACT = { ok: true, value: 'none' } as const;
const passes = (sync: boolean): boolean => {
  const r = requirements({ level: undefined, documented: false, impact: NO_IMPACT, sync });
  return r.okBump && r.okDocs && r.okImpact;
};

describe('syncCheck: a sync of main into a milestone branch', () => {
  it('passes a clean merge of main, and the API check then asks nothing more of its API change', () => {
    syncBranch('sync/clean');
    const result = check(head());
    expect(result.sync).toBe(true);
    expect(passes(result.sync)).toBe(true);
  });

  it('passes a PR straight from main', () => {
    expect(check(git('rev-parse', 'main')).sync).toBe(true);
  });

  it('fails the same change made in a normal PR, whatever its branch is called', () => {
    branch('sync/main-into-m14', BRANCH);
    commit('api.ts', API_AFTER, 'chore: sync main into milestone');
    const result = check(head());
    notSync(result, 'merge commit');
    expect(passes(result.sync)).toBe(false);
  });

  it('fails a cherry-pick of main’s commit', () => {
    branch('pick', BRANCH);
    git('cherry-pick', 'main');
    expect(check(head()).sync).toBe(false);
  });

  it('fails a merge with a hand edit amended into it', () => {
    syncBranch('sync/amended');
    write('milestone.ts', 'export const m = 2;\n');
    git('add', 'milestone.ts');
    git('commit', '-q', '--amend', '--no-edit');
    const result = check(head());
    notSync(result, 'differ');
    expect(passes(result.sync)).toBe(false);
  });

  it('fails a commit after the merge', () => {
    syncBranch('sync/after');
    commit('extra.ts', 'export const x = 1;\n', 'extra');
    expect(check(head()).sync).toBe(false);
  });

  it('fails a commit before the merge', () => {
    branch('sync/before', BRANCH);
    commit('extra.ts', 'export const x = 1;\n', 'extra');
    git('merge', '-q', '--no-ff', '--no-edit', 'main');
    notSync(check(head()), 'first parent');
  });

  it('fails a merge whose conflict was resolved by hand', () => {
    branch('milestone/m15-conflict', 'main~1');
    const tip = commit('api.ts', 'export const a = 2;\n', 'milestone edits the same line');
    branch('sync/conflict', 'milestone/m15-conflict');
    expect(() => git('merge', '-q', '--no-edit', 'main')).toThrow();
    write('api.ts', API_AFTER);
    git('add', 'api.ts');
    git('commit', '-q', '--no-edit');
    notSync(check(head(), { baseRef: 'milestone/m15-conflict', baseSha: tip }), 'conflicts');
  });

  it('fails a merge of a branch that isn’t on main', () => {
    branch('side', 'main');
    commit('side.ts', 'export const s = 1;\n', 'side');
    branch('sync/side', BRANCH);
    git('merge', '-q', '--no-ff', '--no-edit', 'side');
    notSync(check(head()), 'second parent');
  });

  it('fails a merge with main the other way round', () => {
    branch('reversed', 'main');
    git('merge', '-q', '--no-ff', '--no-edit', BRANCH);
    expect(check(head()).sync).toBe(false);
  });

  it('fails a merge with three parents', () => {
    branch('octopus-side', 'main~1');
    commit('octopus.ts', 'export const o = 1;\n', 'octopus side');
    branch('sync/octopus', BRANCH);
    git('merge', '-q', '--no-edit', 'main', 'octopus-side');
    expect(git('rev-list', '--parents', '--max-count=1', 'HEAD').split(' ')).toHaveLength(4);
    notSync(check(head()), 'two parents');
  });

  it('fails when the base isn’t a milestone branch', () => {
    syncBranch('sync/not-milestone');
    expect(check(head(), { baseRef: 'feature/x' }).sync).toBe(false);
    expect(check(head(), { baseRef: 'milestone/a/b' }).sync).toBe(false);
  });

  it('fails closed when main or a commit is missing', () => {
    syncBranch('sync/no-main');
    expect(check(head(), { mainRef: 'origin/main' }).sync).toBe(false);
    expect(check('', {}).sync).toBe(false);
  });
});

describe('the CLI', () => {
  it('reads main from refs/remotes/origin/main, not from a tag named origin/main', () => {
    git('update-ref', 'refs/remotes/origin/main', 'main');
    branch('tagged-side', 'main');
    commit('tagged.ts', 'export const t = 1;\n', 'not on main');
    git('tag', 'origin/main', 'tagged-side');
    branch('sync/tagged', BRANCH);
    git('merge', '-q', '--no-ff', '--no-edit', 'tagged-side');
    const env = { BASE_REF: BRANCH, BASE_SHA: milestoneTip, HEAD_SHA: head() };
    try {
      // With the tag, `origin/main` names the side branch, which isn't on main.
      expect(
        syncCheck(gitIn(dir), {
          ...env,
          baseRef: BRANCH,
          baseSha: milestoneTip,
          headSha: head(),
          mainRef: 'origin/main',
        }).sync,
      ).toBe(true);
      expect(cli(env, gitIn(dir)).sync).toBe(false);
    } finally {
      git('tag', '-d', 'origin/main');
      git('update-ref', '-d', 'refs/remotes/origin/main');
    }
  });

  it('writes sync=true or sync=false to $GITHUB_OUTPUT', () => {
    syncBranch('sync/cli');
    const out = join(dir, 'output');
    write('output', '');
    const env = {
      BASE_REF: BRANCH,
      BASE_SHA: milestoneTip,
      HEAD_SHA: head(),
      MAIN_REF: 'main',
      GITHUB_OUTPUT: out,
    };
    expect(cli(env, gitIn(dir)).sync).toBe(true);
    expect(cli({ ...env, BASE_REF: 'main' }, gitIn(dir)).sync).toBe(false);
    expect(readFileSync(out, 'utf8')).toBe('sync=true\nsync=false\n');
  });
});
