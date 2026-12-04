// Posts a gate result to its PR (M13 Benchmark gate, decisions 2, 3, 7, 11, 13, 16).
// Runs on the dev machine, where `gh` is signed in; the bench server has no credentials.
//
//   node bench/gate/post.ts --pr <number> --baseline <baseline.json> --current <gate.json>
//        [--accept "<metric>: <reason>"]... [--rerun <gate.json>] [--dry-run]
//
// Exit codes: 0 posted (or printed, with --dry-run), 2 bad input or a failed
// `gh`/compare, 3 the verdict fails and needs the one rerun first (nothing posted),
// 4 the PR's head isn't the SHA that was measured (nothing posted).
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import {
  type Accept,
  type Budgets,
  compare,
  parseAccept,
  readJson,
  type Verdict,
} from './compare.ts';
import { render } from './report.ts';
import type { GateResult } from './result.ts';

/** Hidden marker on the first line of the comment, so a later post edits it. */
export const MARKER = '<!-- isoloop-bench-gate -->';
export const CONTEXT = 'bench-gate';

/** Runs `gh` with these arguments (and stdin) and returns its stdout. */
export type Gh = (args: string[], input?: string) => string;

export const realGh: Gh = (args, input) =>
  execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });

export type PostInput = {
  pr: number;
  baseline: GateResult;
  baselineVersion: string;
  current: GateResult;
  rerun?: GateResult;
  budgets: Budgets;
  accept: Accept[];
  dryRun: boolean;
};

export type StatusPayload = { state: 'success' | 'failure'; context: string; description: string };

export type PostOutcome = {
  /** 0 posted or printed, 3 needs the rerun, 4 the head moved. */
  code: 0 | 3 | 4;
  message: string;
  status?: StatusPayload;
  comment?: string;
  /** The existing comment that was edited, when there was one. */
  editedCommentId?: string;
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The short status text, at most 140 characters (GitHub's limit). */
export function describe(v: Verdict): string {
  const regressions = v.metrics.filter((m) => m.status === 'fail').length;
  const crashed = new Set(v.crashes.map((c) => c.bench)).size;
  const text = v.pass
    ? [
        'pass',
        ...(v.accepted.length > 0 ? [`${v.accepted.length} accepted`] : []),
        `${v.baseline.version ?? 'recorded'} baseline`,
      ].join(', ')
    : [
        ...(regressions > 0 ? [plural(regressions, 'regression')] : []),
        ...(crashed > 0 ? [plural(crashed, 'crash')] : []),
      ].join(', ');
  return text.length <= 140 ? text : `${text.slice(0, 137)}...`;
}

export const commentBody = (v: Verdict, secondRun: boolean): string =>
  [
    MARKER,
    ...(secondRun
      ? ['_Second run: the first run failed, so this is the rerun, posted as the result._', '']
      : []),
    render(v),
  ].join('\n');

/** Id of the last existing bench-gate comment on the PR, if any. */
export function findComment(gh: Gh, pr: number): string | undefined {
  const out = gh([
    'api',
    '--paginate',
    `repos/{owner}/{repo}/issues/${pr}/comments`,
    '--jq',
    `.[] | select(.body | contains("${MARKER}")) | .id`,
  ]);
  const ids = out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  return ids.at(-1);
}

export function post(input: PostInput, gh: Gh): PostOutcome {
  const head = gh([
    'pr',
    'view',
    String(input.pr),
    '--json',
    'headRefOid',
    '--jq',
    '.headRefOid',
  ]).trim();
  for (const [name, r] of [
    ['current', input.current],
    ...(input.rerun ? ([['rerun', input.rerun]] as const) : []),
  ] as const)
    if (r.headSha !== head)
      return {
        code: 4,
        message: `refusing to post: #${input.pr} is at ${head.slice(0, 9)} but ${name} measured ${r.headSha.slice(0, 9)}. The status must be for the exact measured SHA; run the gate again on the current head.`,
      };

  const run = (current: GateResult): Verdict =>
    compare(input.baseline, current, input.budgets, {
      accept: input.accept,
      baselineVersion: input.baselineVersion,
    });
  let verdict = run(input.current);
  let secondRun = false;
  let note = '';
  if (!verdict.pass) {
    if (!input.rerun)
      return {
        code: 3,
        message: `the gate fails (${describe(verdict)}); a failed run is rerun once before it is posted. Run it again, then pass the new gate.json with --rerun. Nothing was posted.`,
      };
    verdict = run(input.rerun);
    secondRun = true;
  } else if (input.rerun) note = 'the first run passed, so --rerun was ignored; ';

  const status: StatusPayload = {
    state: verdict.pass ? 'success' : 'failure',
    context: CONTEXT,
    description: describe(verdict),
  };
  const comment = commentBody(verdict, secondRun);
  if (input.dryRun) return { code: 0, message: `${note}dry run: nothing posted`, status, comment };

  gh(['api', `repos/{owner}/{repo}/statuses/${head}`, '--input', '-'], JSON.stringify(status));
  const existing = findComment(gh, input.pr);
  if (existing)
    gh(
      ['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existing}`, '--input', '-'],
      JSON.stringify({ body: comment }),
    );
  else
    gh(
      ['api', `repos/{owner}/{repo}/issues/${input.pr}/comments`, '--input', '-'],
      JSON.stringify({ body: comment }),
    );
  return {
    code: 0,
    message: `${note}posted ${status.state} (${status.description}) to #${input.pr}, ${existing ? `edited comment ${existing}` : 'new comment'}`,
    status,
    comment,
    ...(existing ? { editedCommentId: existing } : {}),
  };
}

if (import.meta.main) {
  const usage =
    'usage: node bench/gate/post.ts --pr <number> --baseline <baseline.json> --current <gate.json> [--accept "<metric>: <reason>"]... [--rerun <gate.json>] [--dry-run]';
  try {
    const { values } = parseArgs({
      options: {
        pr: { type: 'string' },
        baseline: { type: 'string' },
        current: { type: 'string' },
        rerun: { type: 'string' },
        accept: { type: 'string', multiple: true, default: [] },
        'dry-run': { type: 'boolean', default: false },
        budgets: { type: 'string', default: new URL('./budgets.json', import.meta.url).pathname },
      },
    });
    const pr = Number(values.pr);
    if (!Number.isInteger(pr) || pr <= 0 || !values.baseline || !values.current) {
      console.error(usage);
      process.exit(2);
    }
    const out = post(
      {
        pr,
        baseline: readJson(values.baseline),
        baselineVersion: basename(values.baseline, '.json'),
        current: readJson(values.current),
        ...(values.rerun ? { rerun: readJson<GateResult>(values.rerun) } : {}),
        budgets: readJson(values.budgets),
        accept: values.accept.map(parseAccept),
        dryRun: values['dry-run'],
      },
      realGh,
    );
    if (out.status && out.comment)
      console.log(`status ${out.status.state}: ${out.status.description}\n\n${out.comment}`);
    (out.code === 0 ? console.log : console.error)(out.message);
    process.exit(out.code);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  }
}
