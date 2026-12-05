import { describe, expect, it } from 'vitest';
import {
  type Accept,
  type Budgets,
  compare,
  parseAccept,
  readJson,
  ruleFor,
  worseBy,
} from './compare.ts';
import { render } from './report.ts';
import type { GateResult, Metric } from './result.ts';

const budgets = readJson<Budgets>(new URL('./budgets.json', import.meta.url).pathname);

const metric = (id: string, median: number, over: Partial<Metric> = {}): Metric => ({
  id,
  bench: id.split('.')[0] ?? '',
  engine: 'chromium',
  unit: 'records/s',
  better: 'higher',
  values: [median],
  median,
  spread: { min: median, max: median, range: 0, relative: 0 },
  ...over,
});

const run = (metrics: Metric[], over: Partial<GateResult> = {}): GateResult => ({
  schema: 1,
  finishedAt: '2026-12-04T10:00:00Z',
  headSha: 'a'.repeat(40),
  benchCommit: 'b'.repeat(40),
  playwright: '1.65.0',
  node: '24',
  deviceClass: 'base',
  machine: 'bench-machine-1',
  rounds: 5,
  metrics,
  reports: { codec: 'codec lines' },
  failures: [],
  ...over,
});

const T = 'throughput.memory.deliveredPerSec';
const verdictFor = (b: Metric, c: Metric, accept: Accept[] = [], bud = budgets) =>
  compare(run([b]), run([c]), bud, { accept, baselineVersion: '0.2.0' });

describe('minimum absolute change (decision 18)', () => {
  const C = 'click-to-paint.random.overheadP95';
  const ms = (median: number) =>
    metric(C, median, { engine: 'webkit', unit: 'ms', better: 'lower' });

  it('passes a 1 ms reading against a 0 ms baseline', () => {
    const v = verdictFor(ms(0), ms(1));
    expect(v.pass).toBe(true);
    expect(v.metrics[0]?.reasons.join()).toMatch(/under the minimum change of 2 ms/);
  });

  it('fails a 3 ms reading against a 0 ms baseline', () => {
    expect(verdictFor(ms(0), ms(3)).pass).toBe(false);
  });

  it('fails a 2 ms change, which is not under the minimum', () => {
    expect(verdictFor(ms(1), ms(3)).pass).toBe(false);
  });

  it('leaves metrics without a minimum on the percentage alone', () => {
    expect(verdictFor(metric(T, 1000), metric(T, 899)).pass).toBe(false);
  });
});

describe('threshold', () => {
  it('uses 10% when the baseline is steady', () => {
    expect(verdictFor(metric(T, 1000), metric(T, 905)).pass).toBe(true);
    expect(verdictFor(metric(T, 1000), metric(T, 890)).pass).toBe(false);
  });

  it('uses twice the baseline spread when that is larger', () => {
    const noisy = metric(T, 1000, { spread: { min: 800, max: 1100, range: 300, relative: 0.3 } });
    expect(verdictFor(noisy, metric(T, 450)).pass).toBe(true); // 55% worse, 60% allowed
    expect(verdictFor(noisy, metric(T, 390)).pass).toBe(false);
  });

  it('reads direction from better', () => {
    const id = 'click-to-paint.aligned.overheadP95';
    const low = (v: number) => metric(id, v, { unit: 'ms', better: 'lower' });
    expect(verdictFor(low(10), low(13)).metrics[0]?.status).toBe('fail');
    expect(verdictFor(low(10), low(8)).metrics[0]?.status).toBe('pass');
    expect(verdictFor(metric(T, 1000), metric(T, 2000)).metrics[0]?.status).toBe('pass');
    expect(worseBy('lower', 10, 12)).toBeCloseTo(0.2);
    expect(worseBy('higher', 10, 12)).toBeCloseTo(-0.2);
  });
});

const memory = (v: number) => metric(T, v);
const withMet = (met: boolean): Budgets => {
  const b = structuredClone(budgets);
  const rule = ruleFor(b, T, 'chromium');
  if (rule?.budget) rule.budget.met = met;
  return b;
};

describe('budgets', () => {
  it('reports a budget that is not met without failing while met is false', () => {
    const v = verdictFor(memory(40_000), memory(40_000));
    expect(v.pass).toBe(true);
    expect(v.metrics[0]?.budget).toMatchObject({ limit: 50_000, currentMet: false, met: false });
  });

  it('fails a floor only once met is true and the figure drops below it', () => {
    expect(verdictFor(memory(60_000), memory(49_000), [], withMet(true)).metrics[0]?.status).toBe(
      'fail',
    );
    expect(verdictFor(memory(60_000), memory(56_000), [], withMet(true)).pass).toBe(true);
    expect(verdictFor(memory(60_000), memory(56_000), [], withMet(false)).pass).toBe(true);
  });

  it('gates the right things', () => {
    expect(ruleFor(budgets, 'throughput.persistent.deliveredPerSec', 'webkit')?.gated).toBe(false);
    expect(ruleFor(budgets, 'throughput.persistent.deliveredPerSec', 'chromium')?.gated).toBe(true);
    expect(ruleFor(budgets, 'throughput.memory.latencyP95', 'chromium')?.gated).toBe(false);
    expect(ruleFor(budgets, 'click-to-paint.random.p95', 'firefox')?.gated).toBe(false);
    expect(ruleFor(budgets, 'click-to-paint.random.overheadP95', 'firefox')?.budget?.limit).toBe(
      16.7,
    );
    expect(ruleFor(budgets, 'memory.react.perIsolateMB', 'chromium')?.budget?.limit).toBe(12);
    expect(ruleFor(budgets, 'pools.pooled.startMs', 'webkit')?.gated).toBe(true);
    expect(ruleFor(budgets, 'codec.anything', 'chromium')?.gated).toBe(false);
    expect(ruleFor(budgets, 'unknown.metric', 'chromium')).toBeUndefined();
  });

  it('never fails a report-only metric', () => {
    const id = 'throughput.persistent.deliveredPerSec';
    const w = (v: number) => metric(id, v, { engine: 'webkit' });
    const v = verdictFor(w(1000), w(100));
    expect(v.pass).toBe(true);
    expect(v.metrics[0]?.status).toBe('report-only');
  });
});

describe('accept and missing', () => {
  it('turns a failure into an accepted one that keeps the reason', () => {
    const v = verdictFor(metric(T, 1000), metric(T, 500), [
      parseAccept(`${T}: batching trades throughput`),
    ]);
    expect(v.pass).toBe(true);
    expect(v.metrics[0]?.status).toBe('accepted');
    expect(v.accepted).toEqual([{ metric: `${T}@chromium`, reason: 'batching trades throughput' }]);
    expect(v.metrics[0]?.reasons.at(-1)).toBe(
      'accepted by the maintainer: batching trades throughput',
    );
  });

  it('matches id@engine and lists accepts that matched nothing', () => {
    const v = verdictFor(metric(T, 1000), metric(T, 500), [
      parseAccept(`${T}@firefox: other engine`),
      parseAccept('nothing: x'),
    ]);
    expect(v.pass).toBe(false);
    expect(v.unusedAccepts).toEqual([`${T}@firefox`, 'nothing']);
  });

  it('rejects a malformed accept', () => {
    expect(() => parseAccept('no reason')).toThrow();
  });

  it('reports metrics on one side without failing', () => {
    const v = compare(
      run([metric(T, 1000)]),
      run([metric('pools.pooled.startMs', 5, { better: 'lower' })]),
      budgets,
    );
    expect(v.pass).toBe(true);
    expect(v.missing).toEqual({
      onlyBaseline: [`${T}@chromium`],
      onlyCurrent: ['pools.pooled.startMs@chromium'],
    });
    expect(v.metrics.every((m) => m.status === 'missing')).toBe(true);
  });

  it('refuses to compare two machines', () => {
    expect(() => compare(run([]), run([], { machine: 'dev' }), budgets)).toThrow(
      /different machines/,
    );
  });
});

const withFailures = (failures: GateResult['failures']) =>
  compare(run([metric(T, 1000)]), run([metric(T, 1000)], { failures }), budgets);

describe('crashes', () => {
  const crash = { bench: 'throughput', round: 3, exitCode: 1 };

  it('fails the gate when a gated bench crashed in a round, whatever its figures say', () => {
    const v = withFailures([crash]);
    expect(v.pass).toBe(false);
    expect(v.crashes).toEqual([crash]);
    expect(v.metrics[0]?.status).toBe('pass');
  });

  it('is not covered by --accept', () => {
    const v = compare(
      run([metric(T, 1000)]),
      run([metric(T, 1000)], { failures: [crash] }),
      budgets,
      { accept: [parseAccept(`${T}: ok`)] },
    );
    expect(v.pass).toBe(false);
  });

  it('keeps a crash of a bench with no gated metric as a note only', () => {
    const v = withFailures([{ bench: 'codec', round: 2, exitCode: null }]);
    expect(v.pass).toBe(true);
    expect(v.crashes).toEqual([]);
    expect(v.runFailures).toHaveLength(1);
  });

  it('counts a bench that crashed in every round, with no current figures', () => {
    const v = compare(
      run([metric(T, 1000)]),
      run([], {
        failures: [1, 2, 3, 4, 5].map((round) => ({ bench: 'throughput', round, exitCode: 1 })),
      }),
      budgets,
    );
    expect(v.pass).toBe(false);
    expect(v.crashes).toHaveLength(5);
  });

  it('renders as crashed in round N, apart from regressions', () => {
    const md = render(withFailures([crash]));
    expect(md).toContain('**bench-gate: fail**');
    expect(md).toContain('- Bench `throughput` crashed in round 3 (exit 1), which fails the gate');
    expect(md).not.toContain('failed in round');
  });
});

describe('report', () => {
  const v = compare(
    run([
      metric(T, 40_000),
      metric('click-to-paint.aligned.overheadP95', 10, { unit: 'ms', better: 'lower' }),
    ]),
    run([
      metric(T, 30_000, { values: [29_000, 30_000, 31_000] }),
      metric('click-to-paint.aligned.overheadP95', 11, {
        unit: 'ms',
        better: 'lower',
        native: { label: 'main thread', values: [8], median: 8 },
      }),
    ]),
    budgets,
    { baselineVersion: '0.2.0' },
  );
  const md = render(v);

  it('leads with the verdict and the findings, then the table', () => {
    const lines = md.split('\n');
    expect(lines[0]).toBe(
      '**bench-gate: fail** on `aaaaaaaaa`, against 0.2.0. Playwright 1.65.0, device class base, 5 rounds, median shown.',
    );
    expect(md.indexOf('- throughput.memory.deliveredPerSec (chromium)')).toBeLessThan(
      md.indexOf('| Metric'),
    );
    expect(md.indexOf('| Metric')).toBeLessThan(md.indexOf('<details>'));
  });

  it('orders a row as figure, budget, change, native', () => {
    expect(md).toContain(
      '| throughput.memory.deliveredPerSec (chromium) | 30,000 records/s | at least 50,000 records/s: not met (not yet a floor) | -25.0% (worse) |  | fail |',
    );
    expect(md).toContain(
      '| click-to-paint.aligned.overheadP95 (chromium) | 11 ms | at most 16.7 ms: met (not yet a floor) | +10.0% (worse) | 1.38× main thread (8 ms) |  |',
    );
  });

  it('says which way a change went, since the sign depends on the metric', () => {
    const improved = render(
      compare(
        run([
          metric(T, 40_000),
          metric('click-to-paint.aligned.overheadP95', 10, { unit: 'ms', better: 'lower' }),
        ]),
        run([
          metric(T, 44_000),
          metric('click-to-paint.aligned.overheadP95', 9, { unit: 'ms', better: 'lower' }),
        ]),
        budgets,
        { baselineVersion: '0.2.0' },
      ),
    );
    expect(improved).toContain('| +10.0% (better) |');
    expect(improved).toContain('| -10.0% (better) |');
  });

  it('keeps codec and the per-round values in the details', () => {
    expect(md).toContain('codec lines');
    expect(md).toContain(
      '- throughput.memory.deliveredPerSec (chromium): 29,000, 30,000, 31,000 (baseline 40,000, spread 0.0%)',
    );
    expect(md).not.toMatch(/\b(win|gain|faster than native)\b/i);
  });
});
