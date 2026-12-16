import { describe, expect, it, vi } from 'vitest';
import {
  cli,
  githubApi,
  lastVerdict,
  waitForVerdict,
  type Api,
  type Clock,
  type Job,
  type Run,
} from './last-verdict.ts';

const PR = 7;
const ME = 500;

const run = (id: number, status = 'completed', pr = PR): Run => ({
  id,
  status,
  html_url: `https://example.test/runs/${id}`,
  pull_requests: [{ number: pr }],
});
/** The jobs of a run: `gate` and `verdict` conclusions, `verdict` started at minute `at`. */
const jobs = (gate: string | null, verdict: string | null, at = 0): Job[] => [
  { name: 'gate', status: 'completed', conclusion: gate, started_at: null },
  { name: 'review', status: 'completed', conclusion: 'skipped', started_at: null },
  {
    name: 'verdict',
    status: 'completed',
    conclusion: verdict,
    started_at: verdict === 'skipped' ? null : new Date(Date.UTC(2026, 0, 1, 0, at)).toISOString(),
  },
];
const api = (runs: Run[], byRun: Record<number, Job[]>): Api => ({
  runs: async () => runs,
  jobs: async (id) => byRun[id] ?? [],
});
const input = { pr: PR, runId: ME };
/** A clock whose sleep only moves its time on. */
const clock = (): Clock & { t: number } => {
  const c = {
    t: 0,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.t += ms;
    },
  };
  return c;
};
const quiet = (): void => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
};

describe('lastVerdict', () => {
  it('repeats a failed review that a later skipped run would hide', async () => {
    const v = await lastVerdict(
      api([run(100), run(200)], {
        100: jobs('success', 'failure', 1),
        // An earlier run that skipped its review: the gate skipped, the verdict repeated.
        200: jobs('skipped', 'success', 2),
      }),
      input,
    );
    expect(v).toMatchObject({ kind: 'fail', run: { id: 100 } });
  });

  it('passes on a passing review', async () => {
    const v = await lastVerdict(api([run(100)], { 100: jobs('success', 'success', 1) }), input);
    expect(v).toMatchObject({ kind: 'pass', run: { id: 100 } });
  });

  it('takes the verdict that started last, a re-run of an older run included', async () => {
    const v = await lastVerdict(
      api([run(100), run(200)], {
        100: jobs('success', 'success', 9),
        200: jobs('success', 'failure', 3),
      }),
      input,
    );
    expect(v).toMatchObject({ kind: 'pass', run: { id: 100 } });
  });

  it('counts a cancelled review whose verdict failed, and a newer real run wins over it', async () => {
    const cancelled = { 100: jobs('success', 'failure', 1) };
    expect(await lastVerdict(api([run(100)], cancelled), input)).toMatchObject({ kind: 'fail' });
    const v = await lastVerdict(
      api([run(100), run(200)], { ...cancelled, 200: jobs('success', 'success', 2) }),
      input,
    );
    expect(v).toMatchObject({ kind: 'pass', run: { id: 200 } });
  });

  it('has no verdict when only skipped runs ran', async () => {
    const v = await lastVerdict(
      api([run(100), run(200)], {
        100: jobs('skipped', 'success', 1),
        200: jobs('skipped', 'failure', 2),
      }),
      input,
    );
    expect(v).toEqual({ kind: 'none' });
  });

  it('skips verdicts that neither passed nor failed', async () => {
    const v = await lastVerdict(
      api([run(100), run(200)], {
        100: jobs('success', 'success', 1),
        200: jobs('success', 'cancelled', 2),
      }),
      input,
    );
    expect(v).toMatchObject({ kind: 'pass', run: { id: 100 } });
  });

  it('ignores runs of another PR on the same head, and this run', async () => {
    const v = await lastVerdict(
      api([run(100, 'completed', 8), { ...run(ME), status: 'in_progress' }], {
        100: jobs('success', 'success', 1),
        [ME]: jobs('success', 'success', 2),
      }),
      input,
    );
    expect(v).toEqual({ kind: 'none' });
  });

  // Older, and newer: `gh pr create --label` can give the label's run the lower id.
  it.each([100, 600])('waits for run %i still going, which may review', async (id) => {
    const done = { 50: jobs('success', 'success', 1) };
    const reviewing = await lastVerdict(
      api([run(id, 'in_progress'), run(50)], { ...done, [id]: jobs('success', null) }),
      input,
    );
    expect(reviewing).toMatchObject({ kind: 'pending', runs: [{ id }] });
    // Queued: no jobs yet, so its gate may still run.
    const queued = await lastVerdict(api([run(id, 'queued'), run(50)], done), input);
    expect(queued).toMatchObject({ kind: 'pending', runs: [{ id }] });
  });

  it('never waits for a run whose gate was skipped', async () => {
    const v = await lastVerdict(
      api([run(600, 'in_progress'), run(50)], {
        50: jobs('success', 'success', 1),
        600: jobs('skipped', null),
      }),
      input,
    );
    expect(v).toMatchObject({ kind: 'pass', run: { id: 50 } });
  });

  it('breaks a tie in start time by the higher run id', async () => {
    const v = await lastVerdict(
      api([run(200), run(100)], {
        100: jobs('success', 'success', 4),
        200: jobs('success', 'failure', 4),
      }),
      input,
    );
    expect(v).toMatchObject({ kind: 'fail', run: { id: 200 } });
    const w = await lastVerdict(
      api([run(100), run(200)], {
        100: jobs('success', 'failure', 4),
        200: jobs('success', 'success', 4),
      }),
      input,
    );
    expect(w).toMatchObject({ kind: 'pass', run: { id: 200 } });
  });

  it('fails closed on a real verdict without a start time', async () => {
    const broken = jobs('success', 'failure', 2);
    const verdict = broken.find((job) => job.name === 'verdict');
    if (verdict) verdict.started_at = null;
    await expect(
      lastVerdict(
        api([run(100), run(200)], { 100: jobs('success', 'success', 1), 200: broken }),
        input,
      ),
    ).rejects.toThrow('start time');
  });
});

describe('waitForVerdict', () => {
  it('polls until the older run ends, then gives its verdict', async () => {
    let calls = 0;
    const a: Api = {
      runs: async () => [run(100, ++calls < 3 ? 'in_progress' : 'completed')],
      jobs: async () => (calls < 3 ? jobs('success', null) : jobs('success', 'failure', 1)),
    };
    const c = clock();
    const v = await waitForVerdict(a, input, c, 60_000, 10_000);
    expect(v).toMatchObject({ kind: 'fail' });
    expect(c.t).toBe(20_000);
  });

  it('stops at the deadline with the run still going', async () => {
    const a = api([run(100, 'in_progress')], {});
    const c = clock();
    const v = await waitForVerdict(a, input, c, 25_000, 10_000);
    expect(v).toMatchObject({ kind: 'pending' });
    expect(c.t).toBeLessThanOrEqual(25_000);
  });
});

describe('cli', () => {
  const env = { PR: String(PR), RUN_ID: String(ME), HEAD_SHA: 'abcdef1234', WAIT_MINUTES: '1' };
  const still: Clock = { now: () => 0, sleep: async () => {} };

  it('exits 0 only when the last verdict passed', async () => {
    quiet();
    const pass = api([run(100)], { 100: jobs('success', 'success', 1) });
    const fail = api([run(100)], { 100: jobs('success', 'failure', 1) });
    const none = api([], {});
    expect(await cli(env, pass, still)).toBe(0);
    expect(await cli(env, fail, still)).toBe(1);
    expect(await cli(env, none, still)).toBe(1);
  });

  it('fails closed when the lookup fails or the input is missing', async () => {
    quiet();
    const broken: Api = {
      runs: async () => {
        throw new Error('GET runs: 502');
      },
      jobs: async () => [],
    };
    expect(await cli(env, broken, still)).toBe(1);
    const pass = api([run(100)], { 100: jobs('success', 'success', 1) });
    expect(await cli({ ...env, PR: '' }, pass, still)).toBe(1);
    expect(await cli({ ...env, HEAD_SHA: '' }, pass, still)).toBe(1);
    expect(await cli({ ...env, RUN_ID: 'x' }, pass, still)).toBe(1);
  });

  it('fails on a WAIT_MINUTES that is not a number of minutes, rather than waiting forever', async () => {
    quiet();
    const pass = api([run(100)], { 100: jobs('success', 'success', 1) });
    expect(await cli({ ...env, WAIT_MINUTES: 'soon' }, pass, still)).toBe(1);
    expect(await cli({ ...env, WAIT_MINUTES: '-1' }, pass, still)).toBe(1);
    expect(await cli({ ...env, WAIT_MINUTES: '0' }, pass, still)).toBe(0);
  });
});

/** A runs endpoint that claims 500 runs but has 100: page 2 is empty, page 3 a mistake. */
const short = async (url: string): Promise<Response> => {
  if (url.endsWith('&page=3')) throw new Error('read past an empty page');
  const workflow_runs = url.endsWith('&page=1')
    ? Array.from({ length: 100 }, (_, i) => run(i))
    : [];
  return new Response(JSON.stringify({ total_count: 500, workflow_runs }));
};
/** A runs endpoint without `total_count`: one run on page 1, then empty pages. */
const noCount = async (url: string): Promise<Response> =>
  new Response(JSON.stringify({ workflow_runs: url.endsWith('&page=1') ? [run(1)] : [] }));
const respond = (body: unknown) => async (): Promise<Response> =>
  new Response(JSON.stringify(body));
const forbidden = async (): Promise<Response> => new Response('', { status: 403 });
const odd = async (): Promise<Response> =>
  new Response(JSON.stringify({ total_count: 1, workflow_runs: [{ id: 'x' }], jobs: 'none' }));

describe('githubApi', () => {
  it('pages through the runs on the head and reads the latest jobs', async () => {
    const urls: string[] = [];
    const request = async (url: string): Promise<Response> => {
      urls.push(url);
      const body = url.includes('/jobs')
        ? { jobs: jobs('success', 'success', 1) }
        : url.endsWith('&page=1')
          ? { total_count: 101, workflow_runs: Array.from({ length: 100 }, (_, i) => run(i)) }
          : { total_count: 101, workflow_runs: [run(100)] };
      return new Response(JSON.stringify(body));
    };
    const a = githubApi(
      { REPO: 'o/r', WORKFLOW: 'steward.yml', HEAD_SHA: 'abc', GITHUB_TOKEN: 't' },
      request,
    );
    expect(await a.runs()).toHaveLength(101);
    expect(await a.jobs(5)).toHaveLength(3);
    expect(urls[0]).toBe(
      'https://api.github.com/repos/o/r/actions/workflows/steward.yml/runs?head_sha=abc&event=pull_request&per_page=100&page=1',
    );
    expect(urls[2]).toBe('https://api.github.com/repos/o/r/actions/runs/5/jobs?per_page=100');
  });

  it('throws on an error status or an unexpected body', async () => {
    await expect(githubApi({ REPO: 'o/r' }, forbidden).runs()).rejects.toThrow('403');
    await expect(githubApi({ REPO: 'o/r' }, odd).runs()).rejects.toThrow('workflow_runs');
    await expect(githubApi({ REPO: 'o/r' }, odd).jobs(1)).rejects.toThrow('jobs');
    await expect(githubApi({ REPO: 'o/r' }, noCount).runs()).rejects.toThrow('total_count');
  });

  it('stops at an empty page', async () => {
    expect(await githubApi({ REPO: 'o/r' }, short).runs()).toHaveLength(100);
  });

  const good = { name: 'verdict', status: 'completed', conclusion: 'failure', started_at: null };
  it('reads a job whose conclusion and start time are text or null', async () => {
    expect(await githubApi({ REPO: 'o/r' }, respond({ jobs: [good] })).jobs(1)).toHaveLength(1);
  });

  it.each([
    { name: 'verdict', status: 'completed', started_at: null },
    { ...good, conclusion: 1 },
    { name: 'verdict', status: 'completed', conclusion: 'failure' },
    { ...good, started_at: 5 },
  ])('throws on the job %j', async (bad) => {
    await expect(githubApi({ REPO: 'o/r' }, respond({ jobs: [bad] })).jobs(1)).rejects.toThrow(
      'jobs',
    );
  });
});
