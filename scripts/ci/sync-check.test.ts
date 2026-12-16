import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { requirements } from './api-check.ts';
import {
  cli,
  gitIn,
  code,
  hasNewMarkers,
  labelAdded,
  oneLine,
  syncCheck,
  waivers,
  type SyncInput,
  type SyncKind,
  type SyncResult,
} from './sync-check.ts';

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
const write = (file: string, text: string | Uint8Array): void => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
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

/** The result's kind, and a reason that names `why`. */
const expectKind = (result: SyncResult, kind: SyncKind, why?: string): void => {
  expect(result.kind).toBe(kind);
  if (why !== undefined) expect(result.reason).toContain(why);
};

const NO_IMPACT = { ok: true, value: 'none' } as const;
/** Whether the API check asks nothing more of an API change, given what the sync check found. */
const passes = (result: SyncResult, labelled = false): boolean => {
  const { sync } = waivers(result, labelled);
  const r = requirements({ level: undefined, documented: false, impact: NO_IMPACT, sync });
  return r.okBump && r.okDocs && r.okImpact;
};

const bin = (n: number): Uint8Array => new Uint8Array([0, 1, 2, n, 0, 255]);

const conflicted = (name: string): void => {
  branch(name, 'milestone/m16-bin');
  expect(() => git('merge', '-q', '--no-edit', 'bin-main')).toThrow();
};

const finish = (): void => {
  git('rm', '-q', '-f', '--ignore-unmatch', 'gone.txt');
  git('commit', '-q', '--no-edit');
};

const out = (): string => join(dir, 'output');

const envFor = (sha: string) => ({
  BASE_REF: BRANCH,
  BASE_SHA: milestoneTip,
  HEAD_SHA: sha,
  MAIN_REF: 'main',
});

const LABELLED = { EVENT_ACTION: 'labeled', EVENT_LABEL: 'sync-resolved' };

describe('syncCheck: a clean sync of main into a milestone branch', () => {
  it('passes a clean merge of main, and the API check then asks nothing more of its API change', () => {
    syncBranch('sync/clean');
    const result = check(head());
    expectKind(result, 'clean');
    expect(passes(result)).toBe(true);
    expect(waivers(result, false)).toEqual({ sync: true, rules: true });
  });

  it('passes a PR straight from main', () => {
    expectKind(check(git('rev-parse', 'main')), 'clean');
  });

  it('fails the same change made in a normal PR, whatever its branch is called', () => {
    branch('sync/main-into-m14', BRANCH);
    commit('api.ts', API_AFTER, 'chore: sync main into milestone');
    const result = check(head());
    expectKind(result, 'none', 'merge commit');
    expect(passes(result)).toBe(false);
  });

  it('fails a cherry-pick of main’s commit', () => {
    branch('pick', BRANCH);
    git('cherry-pick', 'main');
    expectKind(check(head()), 'none');
  });

  it('fails a commit after the merge', () => {
    syncBranch('sync/after');
    commit('extra.ts', 'export const x = 1;\n', 'extra');
    expectKind(check(head()), 'none');
  });

  it('fails a commit before the merge', () => {
    branch('sync/before', BRANCH);
    commit('extra.ts', 'export const x = 1;\n', 'extra');
    git('merge', '-q', '--no-ff', '--no-edit', 'main');
    expectKind(check(head()), 'none', 'first parent');
  });

  it('fails a merge of a branch that isn’t on main', () => {
    branch('side', 'main');
    commit('side.ts', 'export const s = 1;\n', 'side');
    branch('sync/side', BRANCH);
    git('merge', '-q', '--no-ff', '--no-edit', 'side');
    expectKind(check(head()), 'none', 'second parent');
  });

  it('fails a merge with main the other way round', () => {
    branch('reversed', 'main');
    git('merge', '-q', '--no-ff', '--no-edit', BRANCH);
    expectKind(check(head()), 'none');
  });

  it('fails a merge with three parents', () => {
    branch('octopus-side', 'main~1');
    commit('octopus.ts', 'export const o = 1;\n', 'octopus side');
    branch('sync/octopus', BRANCH);
    git('merge', '-q', '--no-edit', 'main', 'octopus-side');
    expect(git('rev-list', '--parents', '--max-count=1', 'HEAD').split(' ')).toHaveLength(4);
    expectKind(check(head()), 'none', 'two parents');
  });

  it('fails when the base isn’t a milestone branch', () => {
    syncBranch('sync/not-milestone');
    expectKind(check(head(), { baseRef: 'feature/x' }), 'none');
    expectKind(check(head(), { baseRef: 'milestone/a/b' }), 'none');
  });

  it('fails closed when main or a commit is missing', () => {
    syncBranch('sync/no-main');
    expectKind(check(head(), { mainRef: 'origin/main' }), 'none');
    expectKind(check('', {}), 'none');
  });
});

describe('syncCheck: a sync with a resolution', () => {
  it('finds a hand edit amended into the merge, and waives nothing without the label', () => {
    syncBranch('sync/amended');
    write('milestone.ts', 'export const m = 2;\n');
    git('add', 'milestone.ts');
    git('commit', '-q', '--amend', '--no-edit');
    const result = check(head());
    expectKind(result, 'resolved', 'differ');
    expect(result.resolution).toEqual(['milestone.ts']);
    expect(passes(result)).toBe(false);
    expect(passes(result, true)).toBe(true);
  });

  it('finds a conflict resolved by hand, with git’s message', () => {
    branch('milestone/m15-conflict', 'main~1');
    const tip = commit('api.ts', 'export const a = 2;\n', 'milestone edits the same line');
    branch('sync/conflict', 'milestone/m15-conflict');
    expect(() => git('merge', '-q', '--no-edit', 'main')).toThrow();
    write('api.ts', API_AFTER);
    git('add', 'api.ts');
    git('commit', '-q', '--no-edit');
    const result = check(head(), { baseRef: 'milestone/m15-conflict', baseSha: tip });
    expectKind(result, 'resolved');
    expect(result.resolution).toEqual(['api.ts']);
    expect(result.conflicts).toEqual([expect.stringContaining('CONFLICT (content)')]);
  });

  it('refuses a merge committed with its conflict markers', () => {
    branch('milestone/m17-markers', 'main~1');
    const tip = commit('api.ts', 'export const a = 3;\n', 'milestone edits the same line');
    branch('sync/markers', 'milestone/m17-markers');
    expect(() => git('merge', '-q', '--no-edit', 'main')).toThrow();
    git('add', 'api.ts');
    git('commit', '-q', '--no-edit');
    const result = check(head(), { baseRef: 'milestone/m17-markers', baseSha: tip });
    expectKind(result, 'refused', 'conflict markers');
    expect(waivers(result, true)).toEqual({ sync: false, rules: false });
  });

  it('waives the rules pairing only while the resolution leaves docs/adr/ alone', () => {
    syncBranch('sync/note');
    write('note.md', 'x\n');
    git('add', 'note.md');
    git('commit', '-q', '--amend', '--no-edit');
    expect(waivers(check(head()), true)).toEqual({ sync: true, rules: true });

    syncBranch('sync/adr');
    mkdirSync(join(dir, 'docs/adr'), { recursive: true });
    write('docs/adr/0001-x.md', '# ADR 0001\n');
    git('add', 'docs/adr/0001-x.md');
    git('commit', '-q', '--amend', '--no-edit');
    const result = check(head());
    expectKind(result, 'resolved');
    expect(waivers(result, true)).toEqual({ sync: true, rules: false });
    expect(waivers(result, false)).toEqual({ sync: false, rules: false });
  });
});

describe('syncCheck: binary files and markerless conflicts', () => {
  let tip = '';
  const binCheck = (): SyncResult =>
    check(head(), { baseRef: 'milestone/m16-bin', baseSha: tip, mainRef: 'bin-main' });

  beforeAll(() => {
    branch('bin-base', 'main');
    write('logo.bin', bin(0));
    write('gone.txt', 'kept on main\n');
    git('add', 'logo.bin', 'gone.txt');
    git('commit', '-q', '-m', 'binary and text');
    branch('milestone/m16-bin', 'bin-base');
    write('logo.bin', bin(1));
    git('rm', '-q', 'gone.txt');
    git('add', 'logo.bin');
    git('commit', '-q', '-m', 'milestone: new logo, gone.txt deleted');
    tip = head();
    branch('bin-main', 'bin-base');
    write('logo.bin', bin(2));
    write('gone.txt', 'changed on main\n');
    git('add', 'logo.bin', 'gone.txt');
    git('commit', '-q', '-m', 'main: other logo, gone.txt changed');
  });

  it('refuses a binary resolution that matches neither parent', () => {
    conflicted('sync/bin-new');
    write('logo.bin', bin(3));
    git('add', 'logo.bin');
    finish();
    const result = binCheck();
    expectKind(result, 'refused', 'logo.bin');
    expect(waivers(result, true)).toEqual({ sync: false, rules: false });
  });

  it('accepts a binary resolution that is one parent’s version, and lists the markerless conflict', () => {
    conflicted('sync/bin-theirs');
    git('checkout', '--theirs', 'logo.bin');
    git('add', 'logo.bin');
    finish();
    const result = binCheck();
    expectKind(result, 'resolved');
    expect(result.conflicts).toEqual(
      expect.arrayContaining([
        expect.stringContaining('CONFLICT (modify/delete)'),
        expect.stringContaining('logo.bin'),
      ]),
    );
  });
});

/**
 * A milestone branch and a `main` that both change what `base` set up, then a
 * sync branch that merges that `main`, resolved by `resolve` and committed.
 */
const scenario = (
  name: string,
  steps: { base: () => void; milestone: () => void; main: () => void; resolve: () => void },
): SyncResult => {
  branch(`${name}-base`, 'main');
  steps.base();
  git('commit', '-q', '-m', 'base');
  branch(`milestone/${name}`, `${name}-base`);
  steps.milestone();
  git('commit', '-q', '-m', 'milestone');
  const tip = head();
  branch(`${name}-main`, `${name}-base`);
  steps.main();
  git('commit', '-q', '-m', 'main');
  branch(`sync/${name}`, `milestone/${name}`);
  expect(() => git('merge', '-q', '--no-edit', `${name}-main`)).toThrow();
  steps.resolve();
  git('commit', '-q', '--no-edit');
  return check(head(), { baseRef: `milestone/${name}`, baseSha: tip, mainRef: `${name}-main` });
};
const put = (file: string, text: string | Uint8Array): void => {
  write(file, text);
  git('add', file);
};

describe('syncCheck: conflicts without markers, and names git would quote', () => {
  it('takes a modify/delete conflict kept as git wrote it as a resolution, not a refusal', () => {
    const result = scenario('p2', {
      base: () => put('f.txt', 'one\n'),
      milestone: () => git('rm', '-q', 'f.txt'),
      main: () => put('f.txt', 'two\n'),
      resolve: () => git('add', 'f.txt'),
    });
    expectKind(result, 'resolved');
    expect(result.resolution).toEqual([]);
    expect(result.conflicts).toEqual([expect.stringContaining('CONFLICT (modify/delete)')]);
  });

  it('takes a binary conflict resolved to the milestone’s version as a resolution', () => {
    const result = scenario('p3', {
      base: () => put('logo.bin', bin(10)),
      milestone: () => put('logo.bin', bin(11)),
      main: () => put('logo.bin', bin(12)),
      resolve: () => {
        git('checkout', '--ours', 'logo.bin');
        git('add', 'logo.bin');
      },
    });
    expectKind(result, 'resolved');
    expect(result.conflicts).toEqual(
      expect.arrayContaining([expect.stringContaining('CONFLICT (binary)')]),
    );
  });

  it('takes a rename/rename conflict kept as git wrote it as a resolution', () => {
    const result = scenario('p5', {
      base: () => put('a.ts', 'export const a = 1;\n'),
      milestone: () => git('mv', 'a.ts', 'b.ts'),
      main: () => git('mv', 'a.ts', 'c.ts'),
      resolve: () => git('add', '-A'),
    });
    expectKind(result, 'resolved');
    expect(result.conflicts).toEqual([expect.stringContaining('rename/rename')]);
  });

  it('refuses markers committed in a file whose name git would quote', () => {
    const result = scenario('p1', {
      base: () => put('tést.ts', 'a\n'),
      milestone: () => put('tést.ts', 'b\n'),
      main: () => put('tést.ts', 'c\n'),
      resolve: () => git('add', '-A'),
    });
    expectKind(result, 'refused', 'tést.ts');
  });

  it('reads the marker size from the parents’ .gitattributes', () => {
    const result = scenario('p6', {
      base: () => {
        put('.gitattributes', '*.ts conflict-marker-size=4\n');
        put('f.ts', 'a\n');
      },
      milestone: () => put('f.ts', 'b\n'),
      main: () => put('f.ts', 'c\n'),
      resolve: () => git('add', '-A'),
    });
    expect(readFileSync(join(dir, 'f.ts'), 'utf8')).toMatch(/^<{4} /m);
    expect(readFileSync(join(dir, 'f.ts'), 'utf8')).not.toMatch(/^<{7}/m);
    expectKind(result, 'refused', 'conflict markers');
  });

  it('ignores a marker size the PR raises in its own .gitattributes', () => {
    const result = scenario('p7', {
      base: () => put('f.ts', 'a\n'),
      milestone: () => put('f.ts', 'b\n'),
      main: () => put('f.ts', 'c\n'),
      resolve: () => {
        put('.gitattributes', '* conflict-marker-size=20\n');
        git('add', '-A');
      },
    });
    expectKind(result, 'refused', 'f.ts');
  });

  it('merges with the first parent’s attributes, not a merge driver the head adds', () => {
    const result = scenario('p12', {
      base: () => put('f.ts', 'a\n'),
      milestone: () => put('f.ts', 'b\n'),
      main: () => put('f.ts', 'c\n'),
      resolve: () => {
        put('f.ts', 'b\nc\n');
        put('.gitattributes', 'f.ts merge=union\n');
        git('add', '-A');
      },
    });
    expectKind(result, 'resolved');
    expect(result.resolution).toEqual(expect.arrayContaining(['f.ts']));
    expect(result.conflicts).toEqual([expect.stringContaining('f.ts')]);
  });

  it('refuses markers moved to a path git didn’t report as conflicted', () => {
    const result = scenario('p8', {
      base: () => put('f.ts', 'one\ntwo\nthree\nfour\nfive\nsix\n'),
      milestone: () => {
        git('mv', 'f.ts', 'g.ts');
        put('g.ts', 'one\ntwo\nTHREE\nfour\nfive\nsix\n');
      },
      main: () => put('f.ts', 'one\ntwo\n3\nfour\nfive\nsix\n'),
      resolve: () => {
        expect(readFileSync(join(dir, 'g.ts'), 'utf8')).toMatch(/^<{7} /m);
        renameSync(join(dir, 'g.ts'), join(dir, 'moved.ts'));
        git('add', '-A');
      },
    });
    expectKind(result, 'refused', 'moved.ts');
  });

  it.each([
    ['a space', ' moved.ts'],
    ['a tab', '\tmoved.ts'],
    ['a newline', '\nmoved.ts'],
    ['a trailing space', 'moved.ts '],
    ['pathspec magic', ':!moved.ts'],
    ['a glob', '*.ts'],
  ])('refuses markers moved to a path that starts or ends with %s', (_, name) => {
    const id = `ws${name.charCodeAt(0)}${name.length}${name.endsWith(' ') ? 'e' : ''}`;
    const result = scenario(id, {
      base: () => put('f.ts', 'one\ntwo\nthree\nfour\n'),
      milestone: () => put('f.ts', 'one\ntwo\nTHREE\nfour\n'),
      main: () => put('f.ts', 'one\ntwo\n3\nfour\n'),
      resolve: () => {
        renameSync(join(dir, 'f.ts'), join(dir, name));
        git('add', '-A');
      },
    });
    expectKind(result, 'refused', code(name));
  });

  it.each([
    ['committed in the head', true],
    ['only in the working tree', false],
  ])(
    'refuses a binary resolution matching neither parent whatever .gitattributes says %s',
    (_, committed) => {
      const result = scenario(`ga${committed ? 'c' : 'w'}`, {
        base: () => put('logo.bin', bin(20)),
        milestone: () => put('logo.bin', bin(21)),
        main: () => put('logo.bin', bin(22)),
        resolve: () => {
          put('logo.bin', bin(23));
          if (committed) put('.gitattributes', '*.bin diff\n');
          git('add', '-A');
          if (!committed) put('.gitattributes', '*.bin diff\n');
        },
      });
      rmSync(join(dir, '.gitattributes'), { force: true });
      expectKind(result, 'refused', 'logo.bin');
    },
  );

  it.each([
    ['a blob', 'fc1', (args: string[]) => args[0] === 'cat-file'],
    [
      'the head’s entry',
      'fc2',
      (args: string[], sha: string) => args.includes('ls-tree') && args.includes(sha),
    ],
    [
      'a parent’s entry',
      'fc3',
      (args: string[], sha: string) => args.includes('ls-tree') && !args.includes(sha),
    ],
    ['the attributes', 'fc4', (args: string[]) => args.includes('check-attr')],
  ])('fails closed when git can’t read %s', (_, id, fails) => {
    expectKind(
      scenario(id, {
        base: () => put('f.ts', 'a\n'),
        milestone: () => put('f.ts', 'b\n'),
        main: () => put('f.ts', 'c\n'),
        resolve: () => put('f.ts', 'd\n'),
      }),
      'resolved',
    );
    const real = gitIn(dir);
    const sha = head();
    const result = syncCheck((args) => (fails(args, sha) ? undefined : real(args)), {
      baseRef: `milestone/${id}`,
      baseSha: git('rev-parse', `milestone/${id}`),
      headSha: sha,
      mainRef: `${id}-main`,
    });
    expectKind(result, 'none', 'f.ts');
  });

  it('takes binary from the first parent’s attributes, not from a head that drops them', () => {
    const result = scenario('gab', {
      base: () => {
        put('.gitattributes', '*.dat binary\n');
        put('table.dat', 'a\n');
      },
      milestone: () => put('table.dat', 'b\n'),
      main: () => put('table.dat', 'c\n'),
      resolve: () => {
        put('table.dat', 'd\n');
        put('.gitattributes', '');
        git('add', '-A');
      },
    });
    expectKind(result, 'refused', 'table.dat');
  });

  it('takes a file with a NUL in its first 8000 bytes as binary, whatever the attributes say', () => {
    const result = scenario('gan', {
      base: () => {
        put('.gitattributes', '*.bin diff\n');
        put('logo.bin', bin(30));
      },
      milestone: () => put('logo.bin', bin(31)),
      main: () => put('logo.bin', bin(32)),
      resolve: () => {
        put('logo.bin', bin(33));
        git('add', '-A');
      },
    });
    expectKind(result, 'refused', 'logo.bin');
  });

  it('doesn’t refuse marker lines git’s own directory rename moved, merged as git wrote it', () => {
    const fixture = 'start\n<<<<<<< ours\nk\n=======\nk\n>>>>>>> theirs\nend\n';
    const result = scenario('dr', {
      base: () => {
        put('x/a.md', 'a\n');
        put('x/b.md', 'b\n');
      },
      milestone: () => put('x/fixture.md', fixture),
      main: () => git('mv', 'x', 'y'),
      resolve: () => git('add', '-A'),
    });
    expectKind(result, 'resolved');
  });

  it('writes names as code spans, so they can’t mention anyone', () => {
    expect(code('@user.ts')).toBe('`@user.ts`');
    expect(code('a`b.ts')).toBe('``a`b.ts``');
    expect(code('`x')).toBe('`` `x ``');
  });

  it('refuses markers in a file with a NUL past the first 8000 bytes, which git merges as text', () => {
    const lead = 'x\n'.repeat(4500);
    const result = scenario('p9', {
      base: () => put('late.txt', `${lead}\0\na\n`),
      milestone: () => put('late.txt', `${lead}\0\nb\n`),
      main: () => put('late.txt', `${lead}\0\nc\n`),
      resolve: () => git('add', '-A'),
    });
    expectKind(result, 'refused', 'late.txt');
  });

  it('refuses git’s markers in a file that already held lines just like them', () => {
    const doc = 'To resolve:\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> lm-main\n\na\nb\nc\nd\ne\n';
    const result = scenario('lm', {
      base: () => put('doc.md', `${doc}line\n`),
      milestone: () => put('doc.md', `${doc}MILESTONE\n`),
      main: () => put('doc.md', `${doc}MAIN\n`),
      resolve: () => {
        expect(readFileSync(join(dir, 'doc.md'), 'utf8').split('>>>>>>> lm-main')).toHaveLength(3);
        git('add', '-A');
      },
    });
    expectKind(result, 'refused', 'doc.md');
  });

  it('doesn’t refuse marker lines a file already held on both sides', () => {
    const fixture = 'start\n<<<<<<< ours\nkept\n=======\nkept\n>>>>>>> theirs\nend\n';
    branch('p10-base', 'main');
    put('fixture.txt', fixture);
    git('commit', '-q', '-m', 'base');
    branch('milestone/p10', 'p10-base');
    put('m.txt', 'm\n');
    git('commit', '-q', '-m', 'milestone');
    const tip = head();
    branch('p10-main', 'p10-base');
    put('n.txt', 'n\n');
    git('commit', '-q', '-m', 'main');
    branch('sync/p10', 'milestone/p10');
    git('merge', '-q', '--no-ff', '--no-edit', 'p10-main');
    put('fixture.txt', `${fixture}edited\n`);
    git('commit', '-q', '--amend', '--no-edit');
    const result = check(head(), { baseRef: 'milestone/p10', baseSha: tip, mainRef: 'p10-main' });
    expectKind(result, 'resolved');
    expect(result.resolution).toEqual(['fixture.txt']);
  });

  it('counts only marker lines the parents don’t hold', () => {
    const merged = '<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> main\n';
    expect(hasNewMarkers(merged, ['a\n', 'a\n'])).toBe(true);
    expect(hasNewMarkers(merged, [merged, 'a\n'])).toBe(false);
    expect(hasNewMarkers(`${merged}x\n${merged}`, [merged, merged])).toBe(true);
    expect(hasNewMarkers('<<<<<<<<<< x\n>>>>>>>>>> y\n', [], 10)).toBe(true);
    expect(hasNewMarkers('<<<<<<< x\n>>>>>>> y\n', [], 10)).toBe(false);
    expect(hasNewMarkers('a line with <<<<<<< in it\n', [])).toBe(false);
  });
});

describe('labelAdded: the label counts only in the event that adds it', () => {
  it('counts sync-resolved being added', () => {
    expect(labelAdded('labeled', 'sync-resolved')).toBe(true);
  });

  it('doesn’t count it being removed, a push, an edit or another label', () => {
    expect(labelAdded('unlabeled', 'sync-resolved')).toBe(false);
    expect(labelAdded('synchronize', 'sync-resolved')).toBe(false);
    expect(labelAdded('synchronize', undefined)).toBe(false);
    expect(labelAdded('edited', '')).toBe(false);
    expect(labelAdded('labeled', 'no-changeset')).toBe(false);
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
      expectKind(check(head(), { mainRef: 'origin/main' }), 'clean');
      expect(cli(env, gitIn(dir)).kind).toBe('none');
    } finally {
      git('tag', '-d', 'origin/main');
      git('update-ref', '-d', 'refs/remotes/origin/main');
    }
  });

  it('ignores the label on a PR that isn’t a sync', () => {
    branch('feature/labelled', BRANCH);
    commit('api.ts', API_AFTER, 'a normal change');
    expect(cli({ ...envFor(head()), ...LABELLED }, gitIn(dir))).toMatchObject({
      kind: 'none',
      sync: false,
      rules: false,
    });
  });

  it('waives only in the event that added the label: a push after it runs without', () => {
    syncBranch('sync/labelled');
    write('milestone.ts', 'export const m = 3;\n');
    git('add', 'milestone.ts');
    git('commit', '-q', '--amend', '--no-edit');
    expect(cli({ ...envFor(head()), ...LABELLED }, gitIn(dir)).sync).toBe(true);
    // A new push: the label is still on the PR, but this event didn't add it.
    write('milestone.ts', 'export const m = 4;\n');
    git('add', 'milestone.ts');
    git('commit', '-q', '--amend', '--no-edit');
    const after = cli(
      { ...envFor(head()), EVENT_ACTION: 'synchronize', EVENT_LABEL: '' },
      gitIn(dir),
    );
    expect(after).toMatchObject({ kind: 'resolved', sync: false, rules: false });
    // Another label added later doesn't count either.
    expect(
      cli({ ...envFor(head()), EVENT_ACTION: 'labeled', EVENT_LABEL: 'no-changeset' }, gitIn(dir))
        .sync,
    ).toBe(false);
  });

  it('writes kind, sync, rules and the conflicts to $GITHUB_OUTPUT', () => {
    syncBranch('sync/cli');
    write('output', '');
    const env = { ...envFor(head()), GITHUB_OUTPUT: out() };
    expect(cli(env, gitIn(dir)).kind).toBe('clean');
    expect(cli({ ...env, BASE_REF: 'main' }, gitIn(dir)).kind).toBe('none');
    const text = readFileSync(out(), 'utf8');
    expect(text).toMatch(/^kind=clean\nsync=true\nrules=true\nconflicts<<(\S+)\n\n\1\n/);
    expect(text).toContain('kind=none\nsync=false\nrules=false\n');
  });
});

describe('the log', () => {
  it('escapes control characters in names, so a path can’t start a workflow command', () => {
    expect(oneLine('a\n::warning::x\r\tb')).toBe('a\\x0a::warning::x\\x0d\\x09b');
    const name = 'evil\n::warning::x.ts';
    const result = scenario('p11', {
      base: () => put(name, 'a\n'),
      milestone: () => put(name, 'b\n'),
      main: () => put(name, 'c\n'),
      resolve: () => git('add', '-A'),
    });
    expectKind(result, 'refused');
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((t: unknown) => {
      lines.push(String(t));
    });
    try {
      cli(
        {
          BASE_REF: 'milestone/p11',
          BASE_SHA: git('rev-parse', 'milestone/p11'),
          HEAD_SHA: head(),
          MAIN_REF: 'p11-main',
        },
        gitIn(dir),
      );
    } finally {
      spy.mockRestore();
    }
    const logged = lines.join('\n');
    expect(logged).not.toMatch(/^::warning::/m);
    expect(logged).toContain('evil\\x0a::warning::x.ts');
  });
});
