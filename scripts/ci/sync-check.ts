// CI: whether a pull request is a sync of `main` into a milestone branch
// (ADR 0029, decision 8): a PR that brings `main`'s commits into the branch.
// Each of those commits passed every check on its own PR into `main`, so the
// API check, the rules pairing and the steward don't judge them a second time.
//
// Told from git alone, never from the branch name or title. The base must be a
// `milestone/<name>` branch. Then the PR is one of:
// - `clean`: its head is a commit on `main` (a PR straight from `main`), or a
//   merge commit with exactly two parents, the first in the base branch's
//   history and the second on `main`, whose tree is the one `git merge-tree`
//   writes for those two parents: no conflicts and no hand edits.
// - `resolved`: the same two-parent shape, but the tree differs from what
//   git's merge writes by itself, because a conflict was resolved or a file
//   edited. It's judged on the resolution only: everything in it that differs
//   from what git's merge writes by itself (`git show --remerge-diff`). The
//   steward reviews that part. With the maintainer's `sync-resolved` label,
//   added in the event being checked (a later push, edit or label runs the
//   checks again without it), the API check asks the PR for nothing, the
//   resolution's own API changes included, so the maintainer reads the
//   resolution for them first. The rules pairing is waived too, unless the
//   resolution touches `docs/adr/` or `.archeion/`.
// - `refused`: the resolved shape, but the merge was committed with its
//   conflict markers, or a binary file in the resolution is neither parent's
//   version (nobody can review a binary diff). It isn't treated as a sync of
//   any kind.
// - `none`: anything else, including any git error. The PR is checked as usual.
//
// Workflows run this file as it is on `main`
// (`git show refs/remotes/origin/main:…`), so a PR can't change the script it's
// judged by; the workflow YAML still comes from the PR. It imports nothing from
// the repo. Reads BASE_REF (the base branch's name), BASE_SHA, HEAD_SHA,
// MAIN_REF (default `refs/remotes/origin/main`, so a tag named `origin/main`
// can't stand in), EVENT_ACTION and EVENT_LABEL (the event's action and, for
// `labeled`, the label's name). Writes to $GITHUB_OUTPUT:
// - `kind`: clean, resolved, refused or none;
// - `sync`: true when the API check treats the PR as a sync;
// - `rules`: true when the rules pairing is waived;
// - `conflicts`: for a resolved PR, git's conflict messages, one per line;
// - `reason`: why, in one line.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

/** Runs git with `args`: its exit status and output, `undefined` when git can't start. */
export type Git = (args: string[]) => { status: number; stdout: string } | undefined;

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

export type SyncKind = 'clean' | 'resolved' | 'refused' | 'none';

export interface SyncResult {
  kind: SyncKind;
  reason: string;
  /** For `resolved`: the paths whose entry (mode and object) differs from git's own merge. */
  resolution?: string[];
  /** For `resolved`: git's conflict messages, markerless ones (modify/delete, rename, binary, mode) included. */
  conflicts?: string[];
}

/** A milestone branch's name: `milestone/` and one more segment (ADR 0029, decision 6). */
export const MILESTONE = /^milestone\/[^/]+$/;

/** The maintainer's label for a resolved sync. */
export const RESOLVED_LABEL = 'sync-resolved';

/** Paths a resolution may not touch for the rules pairing to stay waived. */
const RULES_PATHS = /^(?:docs\/adr\/|\.archeion\/)/;

const SHA = /^[0-9a-f]{40,64}$/;

const none = (reason: string): SyncResult => ({ kind: 'none', reason });

/** Git's output when it exits 0. */
const ok = (git: Git, args: string[]): string | undefined => {
  const r = git(args);
  return r?.status === 0 ? r.stdout.trim() : undefined;
};

/** True when `a` is `b` or one of its ancestors. */
const ancestor = (git: Git, a: string, b: string): boolean =>
  git(['merge-base', '--is-ancestor', a, b])?.status === 0;

/** A path's tree entry in `commit` as `<mode> <object>`, or `missing`. */
const entry = (git: Git, commit: string, path: string): string => {
  const line = ok(git, ['ls-tree', commit, '--', path]);
  const m = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(line ?? '');
  return m ? `${m[1]} ${m[2]}` : 'missing';
};

/** `git merge-tree --write-tree -z --name-only` output: the tree, the conflicted paths, and the CONFLICT messages. */
export function parseMergeTree(out: string): {
  tree: string;
  conflicted: string[];
  messages: string[];
} {
  const fields = out.split('\0');
  const tree = fields[0]?.trim() ?? '';
  let i = 1;
  const conflicted: string[] = [];
  for (; i < fields.length && fields[i] !== ''; i++) conflicted.push(fields[i] ?? '');
  const messages: string[] = [];
  for (i++; i < fields.length;) {
    const count = Number(fields[i]);
    if (!Number.isInteger(count) || count < 0) break;
    const text = (fields[i + count + 2] ?? '').trim();
    if (/^CONFLICT\b/.test(text)) messages.push(text);
    i += count + 3;
  }
  return { tree, conflicted, messages };
}

/** The conflict marker size for `path` in `commit` (`conflict-marker-size` in .gitattributes), 7 by default. */
const markerSize = (git: Git, commit: string, path: string): number => {
  const out = ok(git, ['check-attr', '--source', commit, 'conflict-marker-size', '--', path]);
  const n = Number(/: conflict-marker-size: (\d+)$/.exec(out ?? '')?.[1]);
  return Number.isInteger(n) && n > 0 ? n : 7;
};

/** True when `text` holds an opening and a closing conflict marker of at least `size` characters. */
export const hasMarkers = (text: string, size = 7): boolean =>
  new RegExp(`^<{${size},} `, 'm').test(text) && new RegExp(`^>{${size},} `, 'm').test(text);

/** What the PR is: a clean sync, a resolved one, a refused one or none (see the file's comment). */
export function syncCheck(git: Git, input: SyncInput): SyncResult {
  const { baseRef, baseSha, headSha, mainRef } = input;
  if (!MILESTONE.test(baseRef))
    return none(`the base branch, ${baseRef}, isn't a milestone branch`);
  if (!SHA.test(baseSha) || !SHA.test(headSha)) return none('the base or head commit is missing');
  const main = ok(git, ['rev-parse', '--verify', '--quiet', `${mainRef}^{commit}`]);
  if (!main) return none(`${mainRef} isn't fetched`);
  if (ancestor(git, headSha, main))
    return { kind: 'clean', reason: `the head, ${headSha}, is a commit on main` };

  const parents = ok(git, ['rev-list', '--parents', '--max-count=1', headSha])
    ?.split(/\s+/)
    .slice(1);
  if (parents?.length !== 2) return none("the head isn't a merge commit with two parents");
  const [ours = '', theirs = ''] = parents;
  if (!ancestor(git, ours, baseSha))
    return none(`the merge's first parent, ${ours}, isn't in ${baseRef}'s history`);
  if (!ancestor(git, theirs, main))
    return none(`the merge's second parent, ${theirs}, isn't on main`);

  // Exits 0 for a clean merge and 1 with conflicts; both write a tree, with
  // markers in it for content conflicts. With -z, paths aren't quoted: the
  // tree, the conflicted paths and an empty field, then each message as a
  // count of paths, the paths, a type and the text.
  const merge = git(['merge-tree', '--write-tree', '-z', '--name-only', ours, theirs]);
  if (!merge || merge.status > 1) return none("git couldn't merge the two parents");
  const { tree, conflicted, messages } = parseMergeTree(merge.stdout);
  const head = ok(git, ['rev-parse', `${headSha}^{tree}`]);
  if (!tree || !head) return none("the merged or the head tree can't be read");
  if (merge.status === 0 && tree === head)
    return {
      kind: 'clean',
      reason: `the head merges main at ${theirs} into ${baseRef}, untouched`,
    };

  // A conflicted file committed with git's markers in it, whatever names the
  // markers carry (`git merge` writes branch names, merge-tree commit ids). A
  // conflict without markers (modify/delete, rename, binary) left as git wrote
  // it is a resolution like any other.
  for (const path of conflicted) {
    const text = ok(git, ['cat-file', '-p', `${headSha}:${path}`]);
    if (text === undefined || text.includes('\0')) continue;
    if (hasMarkers(text, markerSize(git, headSha, path)))
      return { kind: 'refused', reason: `${path} was committed with its conflict markers` };
  }

  // The resolution: every path whose entry (mode and object id) differs from
  // git's own merge, over the union of both trees' paths.
  const raw = ok(git, ['diff-tree', '-r', '--no-renames', '-z', '--name-only', tree, head]);
  if (raw === undefined) return none("the resolution can't be read");
  const resolution = raw.split('\0').filter(Boolean);
  const numstat = ok(git, ['diff', '--numstat', '--no-renames', '-z', tree, head]) ?? '';
  const binary = numstat.split('\0').flatMap((line) => /^-\t-\t([\s\S]+)$/.exec(line)?.[1] ?? []);
  for (const path of binary) {
    const mine = entry(git, headSha, path);
    if (mine !== entry(git, ours, path) && mine !== entry(git, theirs, path))
      return {
        kind: 'refused',
        reason: `the resolution of the binary file ${path} is neither parent's version`,
      };
  }
  return {
    kind: 'resolved',
    reason: `the head merges main at ${theirs} into ${baseRef}, with ${conflicted.length} conflicted path(s), and ${resolution.length} path(s) differ from git's own merge`,
    resolution,
    conflicts: messages,
  };
}

/** The `sync-resolved` label counts only in the event that added it: a later push or edit runs the checks without it. */
export const labelAdded = (action: string | undefined, label: string | undefined): boolean =>
  action === 'labeled' && label === RESOLVED_LABEL;

/** What the checks do with a result: the API check's sync, and whether the rules pairing is waived. */
export function waivers(result: SyncResult, labelled: boolean): { sync: boolean; rules: boolean } {
  if (result.kind === 'clean') return { sync: true, rules: true };
  if (result.kind !== 'resolved' || !labelled) return { sync: false, rules: false };
  return { sync: true, rules: !(result.resolution ?? []).some((p) => RULES_PATHS.test(p)) };
}

/** Git in `cwd`, as `Git` wants it. */
export const gitIn =
  (cwd: string): Git =>
  (args) => {
    const r = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1 << 28,
    });
    return r.error || r.status === null ? undefined : { status: r.status, stdout: r.stdout };
  };

/** The CLI: reads the environment, logs the reason, writes the outputs to $GITHUB_OUTPUT. */
export function cli(
  env: NodeJS.ProcessEnv,
  git: Git,
): SyncResult & { sync: boolean; rules: boolean } {
  let result: SyncResult;
  try {
    result = syncCheck(git, {
      baseRef: env['BASE_REF'] ?? '',
      baseSha: env['BASE_SHA'] ?? '',
      headSha: env['HEAD_SHA'] ?? '',
      mainRef: env['MAIN_REF'] || 'refs/remotes/origin/main',
    });
  } catch (error) {
    result = none(`the check failed: ${String(error)}`);
  }
  const labelled = labelAdded(env['EVENT_ACTION'], env['EVENT_LABEL']);
  const { sync, rules } = waivers(result, labelled);
  console.log(`${result.kind}: ${result.reason}.`);
  if (result.kind === 'resolved') {
    const note = labelled
      ? `The ${RESOLVED_LABEL} label was added in this event: the API check asks this PR for nothing, the resolution's own API changes included${rules ? ', and the rules pairing is waived' : '; the rules pairing still runs, since the resolution touches docs/adr/ or .archeion/'}.`
      : `This PR merges main with a resolution. Without the maintainer's ${RESOLVED_LABEL} label, added last and by itself (it counts only in the event that adds it), main's changes are checked as usual.`;
    console.log(`::notice title=Sync with a resolution::${note}`);
    const summary = env['GITHUB_STEP_SUMMARY'];
    if (summary) appendFileSync(summary, `**Sync with a resolution:** ${note}\n\n`);
  }
  const output = env['GITHUB_OUTPUT'];
  if (output) {
    const lines = (result.conflicts ?? []).join('\n');
    const end = `CONFLICTS_${randomUUID()}`;
    appendFileSync(
      output,
      `kind=${result.kind}\nsync=${sync}\nrules=${rules}\nconflicts<<${end}\n${lines}\n${end}\nreason=${result.reason.replaceAll(/[\r\n]+/g, ' ')}\n`,
    );
  }
  return { ...result, sync, rules };
}

if (import.meta.main) cli(process.env, gitIn(process.cwd()));
