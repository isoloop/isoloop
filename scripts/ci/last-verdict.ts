// CI: the steward's last verdict on a PR's head commit, for a steward run that
// skips its review (`.github/workflows/steward.yml`).
//
// A label change other than `steward-override` and `maintainer-approved`, or
// an edit that leaves the base alone, doesn't rerun the review. Its run still
// ends in a `verdict` check, the newest for that head, so that check repeats
// the last verdict instead of passing: a skipped check would hide an earlier
// failure.
//
// The last verdict comes from the newest run of the steward workflow on the
// same head commit and the same PR whose `gate` job succeeded (it reviewed or
// decided) and whose `verdict` job passed or failed. Every other run on that
// head and PR still going is waited for unless its `gate` was skipped (it can't
// review), whatever its run id: ids don't follow the order of the events, so a
// label added with `gh pr create --label` can get a lower id than the review
// it comes with. A label added during a review thus repeats that review's
// verdict. Newest means the `verdict` job that started last, as GitHub shows
// the newest check of a name. No verdict, a failed lookup, data the lookup
// doesn't expect, or a wait past the deadline fails.
//
// Workflows run this file as it is on `main`. It imports nothing from the
// repo. Reads GITHUB_TOKEN, GITHUB_API_URL (default https://api.github.com),
// REPO (`owner/name`), WORKFLOW (the workflow file, `steward.yml`), PR (the
// number), HEAD_SHA, RUN_ID (this run) and WAIT_MINUTES (default 25). Exits
// 0 when the last verdict passed, 1 otherwise.
import { appendFileSync } from 'node:fs';

/** A workflow run, as the GitHub API lists it. */
export interface Run {
  id: number;
  status: string;
  html_url: string;
  pull_requests: { number: number }[];
}

/** A job of a run (its latest attempt), as the GitHub API lists it. */
export interface Job {
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
}

/** Reads the workflow's runs on the head commit, and a run's jobs. */
export interface Api {
  runs(): Promise<Run[]>;
  jobs(runId: number): Promise<Job[]>;
}

export interface Input {
  /** The PR's number. */
  pr: number;
  /** This run's id: it never counts, and is never waited for. */
  runId: number;
}

export type Verdict =
  | { kind: 'pass' | 'fail'; run: Run }
  | { kind: 'none' }
  | { kind: 'pending'; runs: Run[] };

/** The last real verdict on the head, or the runs that may still give one. */
export async function lastVerdict(api: Api, input: Input): Promise<Verdict> {
  const runs = (await api.runs()).filter(
    (run) => run.id !== input.runId && run.pull_requests.some((p) => p.number === input.pr),
  );
  const jobsOf = await Promise.all(runs.map(async (run) => api.jobs(run.id)));
  const pending: Run[] = [];
  let best: { run: Run; started: number; pass: boolean } | undefined;
  for (const [i, run] of runs.entries()) {
    const jobs = jobsOf[i] ?? [];
    const gate = jobs.find((job) => job.name === 'gate');
    if (run.status !== 'completed') {
      // A gate not yet run, or running, may still lead to a review.
      if (gate?.conclusion !== 'skipped') pending.push(run);
      continue;
    }
    const verdict = jobs.find((job) => job.name === 'verdict');
    if (gate?.conclusion !== 'success') continue;
    if (verdict?.conclusion !== 'success' && verdict?.conclusion !== 'failure') continue;
    const started = Date.parse(verdict.started_at ?? '');
    if (Number.isNaN(started)) throw new Error(`run ${run.id}'s verdict has no start time`);
    if (!best || started > best.started || (started === best.started && run.id > best.run.id)) {
      best = { run, started, pass: verdict.conclusion === 'success' };
    }
  }
  if (pending.length > 0) return { kind: 'pending', runs: pending };
  if (!best) return { kind: 'none' };
  return { kind: best.pass ? 'pass' : 'fail', run: best.run };
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** {@link lastVerdict}, polled every `everyMs` while runs that may review are going, until `deadline`. */
export async function waitForVerdict(
  api: Api,
  input: Input,
  clock: Clock,
  deadline: number,
  everyMs = 20_000,
): Promise<Verdict> {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- polling, one read at a time
    const verdict = await lastVerdict(api, input);
    if (verdict.kind !== 'pending' || clock.now() + everyMs > deadline) return verdict;
    console.log(`Waiting for ${verdict.runs.map((run) => run.html_url).join(', ')}.`);
    // oxlint-disable-next-line no-await-in-loop -- the pause between reads
    await clock.sleep(everyMs);
  }
}

const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (Reflect.get(value, key) as unknown) : undefined;
const isRun = (value: unknown): value is Run =>
  typeof field(value, 'id') === 'number' &&
  typeof field(value, 'status') === 'string' &&
  typeof field(value, 'html_url') === 'string' &&
  Array.isArray(field(value, 'pull_requests'));
const stringOrNull = (value: unknown): boolean => typeof value === 'string' || value === null;
const isJob = (value: unknown): value is Job =>
  typeof field(value, 'name') === 'string' &&
  typeof field(value, 'status') === 'string' &&
  stringOrNull(field(value, 'conclusion')) &&
  stringOrNull(field(value, 'started_at'));
/** `body[key]` as a list of `T`; throws on anything else, so a lookup fails closed. */
const list = <T>(body: unknown, key: string, is: (value: unknown) => value is T): T[] => {
  const items = field(body, key);
  if (!Array.isArray(items)) throw new Error(`the response has no ${key} list`);
  const typed = items.filter(is);
  if (typed.length !== items.length) throw new Error(`the response's ${key} don't match`);
  return typed;
};

/** The GitHub API, read with `fetch`. */
export function githubApi(
  env: NodeJS.ProcessEnv,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Api {
  const base = env['GITHUB_API_URL'] || 'https://api.github.com';
  const repo = env['REPO'] ?? '';
  const get = async (path: string): Promise<unknown> => {
    const res = await request(`${base}/repos/${repo}/${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${env['GITHUB_TOKEN'] ?? ''}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
    const body: unknown = await res.json();
    return body;
  };
  const sha = encodeURIComponent(env['HEAD_SHA'] ?? '');
  const workflow = encodeURIComponent(env['WORKFLOW'] ?? '');
  return {
    async runs() {
      const all: Run[] = [];
      for (let page = 1; ; page++) {
        // oxlint-disable-next-line no-await-in-loop -- each page says whether there's another
        const body = await get(
          `actions/workflows/${workflow}/runs?head_sha=${sha}&event=pull_request&per_page=100&page=${page}`,
        );
        const workflow_runs = list(body, 'workflow_runs', isRun);
        const total_count = field(body, 'total_count');
        if (typeof total_count !== 'number') throw new Error('the runs have no total_count');
        all.push(...workflow_runs);
        if (workflow_runs.length === 0 || all.length >= total_count) return all;
      }
    },
    async jobs(runId) {
      return list(await get(`actions/runs/${runId}/jobs?per_page=100`), 'jobs', isJob);
    },
  };
}

/** The CLI: logs the verdict it repeats, and returns the exit code. */
export async function cli(env: NodeJS.ProcessEnv, api: Api, clock: Clock): Promise<number> {
  const pr = Number(env['PR']);
  const runId = Number(env['RUN_ID']);
  const head = (env['HEAD_SHA'] ?? '').slice(0, 7);
  const note = (text: string, level: 'notice' | 'error'): void => {
    console.log(`::${level}::${text}`);
    const summary = env['GITHUB_STEP_SUMMARY'];
    if (summary) appendFileSync(summary, `${text}\n`);
  };
  if (!Number.isInteger(pr) || !Number.isInteger(runId) || !env['HEAD_SHA']) {
    note('Steward: PR, RUN_ID or HEAD_SHA is missing, so the last verdict is unknown.', 'error');
    return 1;
  }
  const minutes = Number(env['WAIT_MINUTES'] || 25);
  if (!Number.isFinite(minutes) || minutes < 0) {
    note(
      `Steward: WAIT_MINUTES isn't a number of minutes, so the last verdict is unknown.`,
      'error',
    );
    return 1;
  }
  const wait = minutes * 60_000;
  let verdict: Verdict;
  try {
    verdict = await waitForVerdict(api, { pr, runId }, clock, clock.now() + wait);
  } catch (error) {
    note(`Steward: the last verdict on ${head} couldn't be read (${String(error)}).`, 'error');
    return 1;
  }
  const skipped = 'No review ran for this event.';
  if (verdict.kind === 'pass') {
    note(
      `Steward: ${skipped} The last verdict on ${head} passed: ${verdict.run.html_url}`,
      'notice',
    );
    return 0;
  }
  note(
    verdict.kind === 'fail'
      ? `Steward: ${skipped} The last verdict on ${head} failed: ${verdict.run.html_url}`
      : verdict.kind === 'none'
        ? `Steward: ${skipped} ${head} has no verdict yet: push, or close and reopen the PR.`
        : `Steward: ${skipped} The review of ${head} is still going; re-run this check when it ends.`,
    'error',
  );
  return 1;
}

if (import.meta.main) {
  const clock: Clock = {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  process.exitCode = await cli(process.env, githubApi(process.env), clock);
}
