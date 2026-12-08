// CI: whether a pull request is a sync of `main` into a milestone branch
// (ADR 0029, decision 8): a PR that brings `main`'s commits and nothing else.
// Each of those commits passed every check on its own PR into `main`, so the
// API check, the rules pairing and the steward don't judge them a second time.
//
// Told from git alone, never from the branch name, title or labels. A PR is a
// sync when its base is a `milestone/<name>` branch and its head is either:
// - a commit on `main` (a PR straight from `main`), or
// - a merge commit with exactly two parents, the first in the base branch's
//   history and the second on `main`, whose tree is the one `git merge-tree`
//   writes for those two parents: a merge without conflicts and without hand
//   edits. A conflict resolved by hand, an edit amended into the merge, or a
//   commit before or after it, and the PR isn't a sync.
// Any git error counts as "not a sync": the PR is then checked as usual.
//
// Workflows run this file as it is on `main` (`git show refs/remotes/origin/main:…`),
// so a PR can't change the script it's judged by; the workflow YAML still
// comes from the PR. It imports nothing from the repo. Reads BASE_REF (the base
// branch's name), BASE_SHA, HEAD_SHA and MAIN_REF (default `refs/remotes/origin/main`, so a tag named `origin/main` can't stand in), and
// writes `sync=true` or `sync=false` to $GITHUB_OUTPUT.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

/** Runs git with `args`; its trimmed output, or `undefined` when git exits non-zero. */
export type Git = (args: string[]) => string | undefined;

export interface SyncInput {
  /** The base branch's name, `milestone/m14-big-file-split`. */
  baseRef: string;
  /** The base branch's tip. */
  baseSha: string;
  /** The PR's head commit (not GitHub's test merge). */
  headSha: string;
  /** `main` as fetched: `refs/remotes/origin/main`. */
  mainRef: string;
}

export interface SyncResult {
  sync: boolean;
  reason: string;
}

/** A milestone branch's name: `milestone/` and one more segment (ADR 0029, decision 6). */
export const MILESTONE = /^milestone\/[^/]+$/;

const SHA = /^[0-9a-f]{40,64}$/;

const no = (reason: string): SyncResult => ({ sync: false, reason });

/** True when `a` is `b` or one of its ancestors. */
const ancestor = (git: Git, a: string, b: string): boolean =>
  git(['merge-base', '--is-ancestor', a, b]) !== undefined;

/** Whether the PR merges `main` into a milestone branch and does nothing else. */
export function syncCheck(git: Git, input: SyncInput): SyncResult {
  const { baseRef, baseSha, headSha, mainRef } = input;
  if (!MILESTONE.test(baseRef)) return no(`the base branch, ${baseRef}, isn't a milestone branch`);
  if (!SHA.test(baseSha) || !SHA.test(headSha)) return no('the base or head commit is missing');
  const main = git(['rev-parse', '--verify', '--quiet', `${mainRef}^{commit}`]);
  if (!main) return no(`${mainRef} isn't fetched`);
  if (ancestor(git, headSha, main))
    return { sync: true, reason: `the head, ${headSha}, is a commit on main` };

  const parents = git(['rev-list', '--parents', '--max-count=1', headSha])?.split(/\s+/).slice(1);
  if (parents?.length !== 2) return no("the head isn't a merge commit with two parents");
  const [ours = '', theirs = ''] = parents;
  if (!ancestor(git, ours, baseSha))
    return no(`the merge's first parent, ${ours}, isn't in ${baseRef}'s history`);
  if (!ancestor(git, theirs, main))
    return no(`the merge's second parent, ${theirs}, isn't on main`);
  // Exits 1 on conflicts, and then the head can't be an untouched merge.
  const merged = git(['merge-tree', '--write-tree', ours, theirs])?.split('\n')[0];
  if (!merged) return no('merging the two parents conflicts');
  const tree = git(['rev-parse', `${headSha}^{tree}`]);
  if (merged !== tree)
    return no("the merge commit's files differ from a plain merge of its parents");
  return { sync: true, reason: `the head merges main at ${theirs} into ${baseRef}, untouched` };
}

/** Git in `cwd`, as `Git` wants it. */
export const gitIn =
  (cwd: string): Git =>
  (args) => {
    try {
      return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return undefined;
    }
  };

/** The CLI: reads the environment, logs the reason, writes `sync=…` to $GITHUB_OUTPUT. */
export function cli(env: NodeJS.ProcessEnv, git: Git): SyncResult {
  let result: SyncResult;
  try {
    result = syncCheck(git, {
      baseRef: env['BASE_REF'] ?? '',
      baseSha: env['BASE_SHA'] ?? '',
      headSha: env['HEAD_SHA'] ?? '',
      mainRef: env['MAIN_REF'] || 'refs/remotes/origin/main',
    });
  } catch (error) {
    result = { sync: false, reason: `the check failed: ${String(error)}` };
  }
  console.log(`${result.sync ? 'A sync of main' : 'Not a sync of main'}: ${result.reason}.`);
  const output = env['GITHUB_OUTPUT'];
  if (output) appendFileSync(output, `sync=${result.sync}\n`);
  return result;
}

if (import.meta.main) cli(process.env, gitIn(process.cwd()));
