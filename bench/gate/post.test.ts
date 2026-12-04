import { describe, expect, it } from 'vitest';
import { type Budgets, readJson } from './compare.ts';
import { type Gh, MARKER, type PostInput, post } from './post.ts';
import type { GateResult, Metric } from './result.ts';

const budgets = readJson<Budgets>(new URL('./budgets.json', import.meta.url).pathname);
const T = 'throughput.memory.deliveredPerSec';
const SHA = 'a'.repeat(40);

const metric = (median: number): Metric => ({
  id: T,
  bench: 'throughput',
  engine: 'chromium',
  unit: 'records/s',
  better: 'higher',
  values: [median],
  median,
  spread: { min: median, max: median, range: 0, relative: 0 },
});

const run = (median: number, over: Partial<GateResult> = {}): GateResult => ({
  schema: 1,
  finishedAt: '2026-12-04T10:00:00Z',
  headSha: SHA,
  benchCommit: 'b'.repeat(40),
  playwright: '1.65.0',
  node: '24',
  deviceClass: 'base',
  machine: 'bench-machine-1',
  rounds: 5,
  metrics: [metric(median)],
  reports: {},
  failures: [],
  ...over,
});

type Call = { args: string[]; input?: string | undefined };
const fakeGh = (head = SHA, comments: string[] = []) => {
  const calls: Call[] = [];
  const gh: Gh = (args, input) => {
    calls.push({ args, input });
    if (args[0] === 'pr') return `${head}\n`;
    if (args.includes('--paginate')) return comments.map((c) => `${c}\n`).join('');
    return '';
  };
  return { gh, calls };
};

const input = (current: GateResult, over: Partial<PostInput> = {}): PostInput => ({
  pr: 7,
  baseline: run(1000),
  baselineVersion: '0.2.0',
  current,
  budgets,
  accept: [],
  dryRun: false,
  ...over,
});

const writes = (calls: Call[]) =>
  calls.filter((c) => c.args[0] === 'api' && !c.args.includes('--paginate'));

describe('post', () => {
  it('refuses when the PR head is not the measured SHA', () => {
    const { gh, calls } = fakeGh('c'.repeat(40));
    const out = post(input(run(1000)), gh);
    expect(out.code).toBe(4);
    expect(out.message).toContain('exact measured SHA');
    expect(writes(calls)).toEqual([]);
  });

  it('refuses a rerun measured at another SHA', () => {
    const { gh } = fakeGh();
    const out = post(input(run(500), { rerun: run(500, { headSha: 'd'.repeat(40) }) }), gh);
    expect(out.code).toBe(4);
  });

  it('asks for the rerun, posting nothing, when the verdict fails', () => {
    const { gh, calls } = fakeGh();
    const out = post(input(run(500)), gh);
    expect(out.code).toBe(3);
    expect(out.message).toContain('rerun');
    expect(writes(calls)).toEqual([]);
  });

  it('asks for the rerun on a crash too', () => {
    const { gh } = fakeGh();
    const out = post(
      input(run(1000, { failures: [{ bench: 'throughput', round: 2, exitCode: 1 }] })),
      gh,
    );
    expect(out.code).toBe(3);
    expect(out.message).toContain('1 crash');
  });

  it('posts a passing first run as success, with a new comment', () => {
    const { gh, calls } = fakeGh();
    const out = post(input(run(1000)), gh);
    expect(out.code).toBe(0);
    expect(out.status).toEqual({
      state: 'success',
      context: 'bench-gate',
      description: 'pass, 0.2.0 baseline',
    });
    const w = writes(calls);
    expect(w).toHaveLength(2);
    expect(w[0]?.args).toContain(`repos/{owner}/{repo}/statuses/${SHA}`);
    expect(w[1]?.args).toContain('repos/{owner}/{repo}/issues/7/comments');
    expect(w[1]?.args).not.toContain('PATCH');
    expect(w[1]?.input).toContain(`{"body":"${MARKER}\\n`);
  });

  it('edits the existing bench-gate comment instead of adding one', () => {
    const { gh, calls } = fakeGh(SHA, ['11', '22']);
    const out = post(input(run(1000)), gh);
    expect(out.editedCommentId).toBe('22');
    const last = writes(calls).at(-1);
    expect(last?.args).toEqual([
      'api',
      '-X',
      'PATCH',
      'repos/{owner}/{repo}/issues/comments/22',
      '--input',
      '-',
    ]);
  });

  it('posts the rerun as the result and says it is the second run', () => {
    const { gh, calls } = fakeGh();
    const out = post(input(run(500), { rerun: run(1000) }), gh);
    expect(out.code).toBe(0);
    expect(out.status?.state).toBe('success');
    expect(out.comment).toContain('Second run');
    expect(writes(calls)).toHaveLength(2);
  });

  it('posts a failing rerun as a failure status', () => {
    const { gh } = fakeGh();
    const out = post(input(run(500), { rerun: run(400) }), gh);
    expect(out.code).toBe(0);
    expect(out.status).toMatchObject({ state: 'failure', description: '1 regression' });
  });

  it('ignores a rerun when the first run passed', () => {
    const { gh } = fakeGh();
    const out = post(input(run(1000), { rerun: run(1) }), gh);
    expect(out.status?.state).toBe('success');
    expect(out.comment).not.toContain('Second run');
    expect(out.message).toContain('--rerun was ignored');
  });

  it('counts accepted regressions in a passing description', () => {
    const { gh } = fakeGh();
    const out = post(input(run(500), { accept: [{ metric: T, reason: 'batching' }] }), gh);
    expect(out.status?.description).toBe('pass, 1 accepted, 0.2.0 baseline');
  });

  it('prints instead of posting with a dry run', () => {
    const { gh, calls } = fakeGh();
    const out = post(input(run(1000), { dryRun: true }), gh);
    expect(out.code).toBe(0);
    expect(out.comment).toContain(MARKER);
    expect(writes(calls)).toEqual([]);
  });

  it('describes regressions and crashes together', () => {
    const { gh } = fakeGh();
    const failures = [{ bench: 'throughput', round: 2, exitCode: 1 }];
    const out = post(input(run(500, { failures }), { rerun: run(500, { failures }) }), gh);
    expect(out.status?.description).toBe('1 regression, 1 crash');
  });
});
