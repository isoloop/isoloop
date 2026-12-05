/// <reference lib="dom" />
/*
 * Bus throughput bench (plan m2-bus, task 13; design §9).
 *
 * One publisher isolate and 10 subscriber isolates, each its own worker,
 * wired to the bus worker with MessageChannels; nothing crosses the main
 * thread. The publisher sends RECORDS records of about 200 bytes, keeping at
 * most WINDOW unanswered, each stamped with an absolute high-resolution time
 * (`timeOrigin + now()`, comparable across workers). Each subscriber reports
 * how many it got, when the first was sent and the last arrived, and the
 * delivery latency of every record.
 *
 * Reported: records/s delivered (all subscribers together, first send to last
 * delivery), records/s published, p50/p95/p99 delivery latency, and how long
 * the bus took to load its contracts. Report only: it sets the budget
 * (≥ 50k records/s delivered) and is the baseline for the M5 engine.
 *
 * Run twice: on a `memory` topic, and on a `persistent` one (M2b task 22),
 * where each publish is acknowledged once its group commit is in OPFS. Those
 * two are the gated cases (bench/gate); their names and numbers stay as they are.
 *
 * With BENCH_MATRIX=1 the M5b matrix runs as well (plan m5b-delivery-batching,
 * work item 1), never gated: the memory topic at 1, 10, 50 and 100 subscribers
 * (`bus-matrix-memory-<n>-<engine>.json`), one publish per task
 * (`bus-matrix-pertask-<engine>.json`), a single-record latency case
 * (`bus-single-<engine>.json`) and a 10-subscriber case with a real Zod schema
 * (`bus-zod-<engine>.json`). None of these names match `bus-throughput-*`, which
 * is what the gate's extractor reads. BENCH_VARIANT labels every report.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { expect, type Page, test, type TestInfo } from '@playwright/test';
import { HARNESS } from '../../e2e/servers';

const SUBSCRIBERS = 10;
const RECORDS = 20_000;
const WINDOW = 500;
const MATRIX = process.env['BENCH_MATRIX'] === '1';
const VARIANT = process.env['BENCH_VARIANT'] || 'main';
/**
 * M5b spike: the kernel config each variant runs with. `a` is prototype A
 * (client publish batching), `b-*` prototype B (broker coalescing), `ab-*` both.
 */
const B: Record<string, object> = {
  fixed: { mode: 'fixed', window: 'tick' },
  adaptive: { mode: 'adaptive', window: 'tick' },
  'fixed-1ms': { mode: 'fixed', window: 1 },
  'adaptive-1ms': { mode: 'adaptive', window: 1 },
};
const configFor = (v: string): object => {
  if (v === 'a') return { bus: { batchPublish: true } };
  const [, which = '', mode = ''] = /^(b|ab)-(.+)$/.exec(v) ?? [];
  const coalesce = B[mode];
  if (!coalesce) return {};
  return { bus: { coalesce, ...(which === 'ab' ? { batchPublish: true } : {}) } };
};
const BUS_CONFIG = configFor(VARIANT);
/** The matrix keeps total deliveries about the same: records per publisher shrink as subscribers grow. */
const recordsFor = (subscribers: number): number => Math.min(20_000, 200_000 / subscribers);
const SINGLE_RECORDS = 200;
const SINGLE_GAP_MS = 50;

/** The contracts, as module source: a schema that only checks the shape. */
const contractsFor = (durability: Durability, zodUrl?: string) => `${
  zodUrl === undefined
    ? `const schema = { '~standard': { version: 1, vendor: 'bench', validate: (value) =>
  typeof value === 'object' && value !== null ? { value } : { issues: [{ message: 'object', path: [] }] } } };`
    : `import { z } from '${zodUrl}';
const schema = z.object({ seq: z.number(), sentAt: z.number(), pad: z.string() });`
}
const any = { '~standard': { version: 1, vendor: 'bench', validate: (value) => ({ value }) } };
const topics = [
  { name: 'tp.v1', schema, retention: { kind: 'last-n', n: 50000 }, durability: '${durability}' },
  { name: 'tp.ctl.v1', schema: any, retention: { kind: 'last-n', n: 1000 } },
];
export default { '~isoloop': 'contracts', topics, get: (n) => topics.find((t) => t.name === n) };
`;

const SUBSCRIBER = `
const tp = { name: 'tp.v1' };
const ctl = { name: 'tp.ctl.v1' };
const abs = () => performance.timeOrigin + performance.now();
export default {
  start(ctx) {
    const total = ctx.config.records;
    const latencies = [];
    let firstSent = 0;
    let lastRecv = 0;
    ctx.bus.subscribe(tp, (r) => {
      const now = abs();
      if (latencies.length === 0) firstSent = r.value.sentAt;
      latencies.push(now - r.value.sentAt);
      lastRecv = now;
      if (latencies.length === total)
        void ctx.bus.publish(ctl, { done: ctx.id, firstSent, lastRecv, latencies });
    }, { from: 'latest' });
    // Subscribed: tell the host. The subscribe is answered before any later publish is delivered.
    setTimeout(() => void ctx.bus.publish(ctl, { ready: ctx.id }), 100);
  },
};
`;

const PUBLISHER = `
const tp = { name: 'tp.v1' };
const ctl = { name: 'tp.ctl.v1' };
const abs = () => performance.timeOrigin + performance.now();
export default {
  start(ctx) {
    const { records, window } = ctx.config;
    const pad = 'x'.repeat(80); // about 200 bytes with the other fields, as the bus counts them
    let started = false;
    ctx.bus.subscribe(ctl, async (r) => {
      if (started || r.value.go !== true) return;
      started = true;
      const t0 = abs();
      let sent = 0;
      let inFlight = 0;
      await new Promise((resolve) => {
        const pump = () => {
          while (inFlight < window && sent < records) {
            inFlight++;
            const seq = sent++;
            ctx.bus.publish(tp, { seq, sentAt: abs(), pad }).then(() => {
              inFlight--;
              if (sent === records && inFlight === 0) resolve();
              else pump();
            });
          }
        };
        pump();
      });
      void ctx.bus.publish(ctl, { published: records, ms: abs() - t0 });
    }, { from: 'latest' });
  },
};
`;

/** One publish at a time, a gap after each: an idle subscriber gets one record at a time. */
const SINGLE_PUBLISHER = `
const tp = { name: 'tp.v1' };
const ctl = { name: 'tp.ctl.v1' };
const abs = () => performance.timeOrigin + performance.now();
export default {
  start(ctx) {
    const { records, gapMs } = ctx.config;
    const pad = 'x'.repeat(80);
    let started = false;
    ctx.bus.subscribe(ctl, async (r) => {
      if (started || r.value.go !== true) return;
      started = true;
      const t0 = abs();
      for (let seq = 0; seq < records; seq++) {
        await ctx.bus.publish(tp, { seq, sentAt: abs(), pad });
        await new Promise((resolve) => setTimeout(resolve, gapMs));
      }
      void ctx.bus.publish(ctl, { published: records, ms: abs() - t0 });
    }, { from: 'latest' });
  },
};
`;

/**
 * One publish per macrotask, as an app that publishes from an event handler does:
 * a MessageChannel tick between publishes (setTimeout would be clamped to 4 ms),
 * still at most `window` unanswered.
 */
const PERTASK_PUBLISHER = `
const tp = { name: 'tp.v1' };
const ctl = { name: 'tp.ctl.v1' };
const abs = () => performance.timeOrigin + performance.now();
export default {
  start(ctx) {
    const { records, window } = ctx.config;
    const pad = 'x'.repeat(80);
    const channel = new MessageChannel();
    const tick = () =>
      new Promise((resolve) => {
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
      });
    let started = false;
    ctx.bus.subscribe(ctl, async (r) => {
      if (started || r.value.go !== true) return;
      started = true;
      const t0 = abs();
      let inFlight = 0;
      let room = null;
      for (let seq = 0; seq < records; seq++) {
        while (inFlight >= window) await new Promise((resolve) => (room = resolve));
        inFlight++;
        ctx.bus.publish(tp, { seq, sentAt: abs(), pad }).then(() => {
          inFlight--;
          const wake = room;
          room = null;
          if (wake) wake();
        });
        await tick();
      }
      while (inFlight > 0) await new Promise((resolve) => (room = resolve));
      void ctx.bus.publish(ctl, { published: records, ms: abs() - t0 });
    }, { from: 'latest' });
  },
};
`;

type Durability = 'memory' | 'persistent';

const round = (x: number): number => Math.round(x * 100) / 100;

const percentiles = (xs: number[]) => {
  const s = [...xs];
  s.sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? Number.NaN;
  return {
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    p99: round(at(0.99)),
    max: round(s.at(-1) ?? 0),
  };
};

type Done = { done: string; firstSent: number; lastRecv: number; latencies: number[] };
type Published = { published: number; ms: number };

type Result = {
  done: Done[];
  published: Published;
  busReadyMs: number;
  messages: Record<string, number>;
  degraded?: string;
};

type Run = {
  durability: Durability;
  subscribers: number;
  records: number;
  publisher: string;
  /** Extra publisher config, besides `records` and `window`. */
  gapMs?: number;
  zod?: boolean;
};

/** One bench run in the page: a kernel, N subscriber isolates and one publisher. */
async function run(page: Page, r: Run): Promise<Result> {
  await page.goto(HARNESS);
  await expect(page.locator('body[data-ready]')).toBeAttached();
  const zodUrl = r.zod ? await page.evaluate(() => window.harness.zodUrl) : undefined;
  const out: unknown = await page.evaluate(
    async ({
      contracts,
      publisher,
      subscriber,
      subscribers,
      records,
      window: win,
      gapMs,
      busConfig,
    }) => {
      // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page
      const blob = (code: string) =>
        URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const t0 = performance.now();
      const kernel = await window.harness.createBusKernel(blob(contracts), busConfig);
      let busReadyMs = -1;
      kernel.on('bus:ready', () => {
        busReadyMs = performance.now() - t0;
      });
      let degraded: string | undefined;
      kernel.on('bus:durability_degraded', ({ reason }) => {
        degraded = reason;
      });
      const ctl = { name: 'tp.ctl.v1' };
      const ready = new Set<string>();
      const done: unknown[] = [];
      let published: unknown;
      const all = new Promise<void>((resolve) => {
        kernel.subscribe(ctl, (rec) => {
          const v = rec.value;
          if (typeof v !== 'object' || v === null) return;
          if ('ready' in v) {
            ready.add(String(v.ready));
            if (ready.size === subscribers) void kernel.publish(ctl, { go: true });
          }
          if ('done' in v) done.push(v);
          if ('published' in v) published = v;
          if (done.length === subscribers && published) resolve();
        });
      });
      const grants = { publish: ['tp.v1', 'tp.ctl.v1'], subscribe: ['tp.v1', 'tp.ctl.v1'] };
      const sub = blob(subscriber);
      for (let i = 0; i < subscribers; i++)
        kernel.spawn({ id: `S${i}`, src: sub, grants, config: { records } });
      kernel.spawn({
        id: 'P',
        src: blob(publisher),
        grants,
        config: { records, window: win, gapMs },
      });
      await all;
      const messages = kernel.debug.messages();
      await kernel.destroy();
      return { done, published, busReadyMs, messages, degraded };
    },
    {
      contracts: contractsFor(r.durability, zodUrl),
      publisher: r.publisher,
      subscriber: SUBSCRIBER,
      subscribers: r.subscribers,
      records: r.records,
      window: WINDOW,
      gapMs: r.gapMs ?? 0,
      busConfig: BUS_CONFIG,
    },
  );
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the shape page.evaluate returned above
  return out as Result;
}

const write = async (info: TestInfo, file: string, report: unknown): Promise<void> => {
  console.log(JSON.stringify(report, null, 2));
  await info.attach(`${file}.json`, {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
  await mkdir('bench-results', { recursive: true });
  await writeFile(
    `bench-results/${file}-${info.project.name}.json`,
    `${JSON.stringify(report, null, 2)}\n`,
  );
};

/** The throughput figures shared by the gated and the matrix reports. */
const figures = (result: Result, subscribers: number, records: number) => {
  const first = Math.min(...result.done.map((d) => d.firstSent));
  const last = Math.max(...result.done.map((d) => d.lastRecv));
  const delivered = result.done.reduce((n, d) => n + d.latencies.length, 0);
  const seconds = (last - first) / 1000;
  return {
    delivered,
    expected: subscribers * records,
    deliveredPerSec: Math.round(delivered / seconds),
    publishedPerSec: Math.round(result.published.published / (result.published.ms / 1000)),
    latencyMs: percentiles(result.done.flatMap((d) => d.latencies)),
  };
};

for (const durability of ['memory', 'persistent'] as const) {
  test(`bus throughput, ${durability}: 1 publisher, 10 subscribers, 200-byte records`, async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    const result = await run(page, {
      durability,
      subscribers: SUBSCRIBERS,
      records: RECORDS,
      publisher: PUBLISHER,
    });
    const f = figures(result, SUBSCRIBERS, RECORDS);
    const report = {
      bench: 'bus-throughput',
      variant: VARIANT,
      browser: info.project.name,
      durability,
      /** Where the topic lived: OPFS, or memory (a memory topic, or a degraded persistent one). */
      storage:
        durability === 'memory'
          ? 'memory'
          : result.degraded === undefined
            ? 'opfs'
            : `memory (${result.degraded})`,
      subscribers: SUBSCRIBERS,
      records: RECORDS,
      window: WINDOW,
      recordBytes: '≈200 (as the bus estimates them)',
      deliveredPerSec: f.deliveredPerSec,
      publishedPerSec: f.publishedPerSec,
      latencyMs: f.latencyMs,
      contractsLoadMs: round(result.busReadyMs),
      /** Design §9: ≥ 50k records/s delivered. Report only. */
      budget: { deliveredPerSec: 50_000, enforced: false },
      /** I7: what the main thread saw, by message type. */
      mainThreadMessages: result.messages,
    };
    console.log(
      `bus throughput, ${durability} on ${report.storage}: ${report.deliveredPerSec} records/s delivered, ${report.publishedPerSec} published, ` +
        `latency p50 ${report.latencyMs.p50} / p95 ${report.latencyMs.p95} ms, contracts ${report.contractsLoadMs} ms`,
    );
    await write(info, `bus-throughput-${durability}`, report);
    expect(f.delivered).toBe(f.expected);
    expect(result.messages['deliver'] ?? 0).toBe(0);
  });
}

// The M5b matrix: never gated, only with BENCH_MATRIX=1. File names start with
// `bus-matrix-`, `bus-single-` and `bus-zod-`, which bench/gate/extract.ts ignores.
test.describe('M5b matrix', () => {
  test.skip(!MATRIX, 'set BENCH_MATRIX=1');

  for (const subscribers of [1, 10, 50, 100]) {
    const records = recordsFor(subscribers);
    test(`bus matrix, memory: 1 publisher, ${subscribers} subscribers`, async ({ page }, info) => {
      test.setTimeout(300_000);
      const result = await run(page, {
        durability: 'memory',
        subscribers,
        records,
        publisher: PUBLISHER,
      });
      const f = figures(result, subscribers, records);
      const report = {
        bench: 'bus-matrix',
        variant: VARIANT,
        browser: info.project.name,
        durability: 'memory',
        subscribers,
        records,
        window: WINDOW,
        recordBytes: '≈200 (as the bus estimates them)',
        deliveredPerSec: f.deliveredPerSec,
        publishedPerSec: f.publishedPerSec,
        latencyMs: f.latencyMs,
        contractsLoadMs: round(result.busReadyMs),
        mainThreadMessages: result.messages,
      };
      console.log(
        `bus matrix, ${subscribers} subscribers: ${f.deliveredPerSec} records/s delivered, ${f.publishedPerSec} published`,
      );
      await write(info, `bus-matrix-memory-${subscribers}`, report);
      expect(f.delivered).toBe(f.expected);
    });
  }

  test('bus matrix, memory: 1 publisher, one publish per task, 10 subscribers', async ({
    page,
  }, info) => {
    test.setTimeout(300_000);
    const result = await run(page, {
      durability: 'memory',
      subscribers: SUBSCRIBERS,
      records: RECORDS,
      publisher: PERTASK_PUBLISHER,
    });
    const f = figures(result, SUBSCRIBERS, RECORDS);
    const report = {
      bench: 'bus-matrix-pertask',
      variant: VARIANT,
      browser: info.project.name,
      durability: 'memory',
      /** One publish per macrotask (a MessageChannel tick between them), at most `window` unanswered. */
      publishShape: 'one per task',
      subscribers: SUBSCRIBERS,
      records: RECORDS,
      window: WINDOW,
      recordBytes: '≈200 (as the bus estimates them)',
      deliveredPerSec: f.deliveredPerSec,
      publishedPerSec: f.publishedPerSec,
      latencyMs: f.latencyMs,
      contractsLoadMs: round(result.busReadyMs),
      mainThreadMessages: result.messages,
    };
    console.log(
      `bus matrix, one publish per task: ${f.deliveredPerSec} records/s delivered, ${f.publishedPerSec} published, ` +
        `latency p50 ${f.latencyMs.p50} / p95 ${f.latencyMs.p95} / p99 ${f.latencyMs.p99} ms`,
    );
    await write(info, 'bus-matrix-pertask', report);
    expect(f.delivered).toBe(f.expected);
  });

  test('bus single record: 1 publisher, 1 idle subscriber, memory', async ({ page }, info) => {
    test.setTimeout(120_000);
    const result = await run(page, {
      durability: 'memory',
      subscribers: 1,
      records: SINGLE_RECORDS,
      publisher: SINGLE_PUBLISHER,
      gapMs: SINGLE_GAP_MS,
    });
    const latencyMs = percentiles(result.done.flatMap((d) => d.latencies));
    const report = {
      bench: 'bus-single',
      variant: VARIANT,
      browser: info.project.name,
      durability: 'memory',
      subscribers: 1,
      records: SINGLE_RECORDS,
      gapMs: SINGLE_GAP_MS,
      /** Publish to delivery of one record, with nothing else in flight. */
      latencyMs,
      mainThreadMessages: result.messages,
    };
    console.log(
      `bus single record: p50 ${latencyMs.p50} / p95 ${latencyMs.p95} / p99 ${latencyMs.p99} / max ${latencyMs.max} ms`,
    );
    await write(info, 'bus-single', report);
    expect(result.done.reduce((n, d) => n + d.latencies.length, 0)).toBe(SINGLE_RECORDS);
  });

  test('bus zod: 1 publisher, 10 subscribers, memory, a Zod schema', async ({ page }, info) => {
    test.setTimeout(180_000);
    const result = await run(page, {
      durability: 'memory',
      subscribers: SUBSCRIBERS,
      records: RECORDS,
      publisher: PUBLISHER,
      zod: true,
    });
    const f = figures(result, SUBSCRIBERS, RECORDS);
    const report = {
      bench: 'bus-zod',
      variant: VARIANT,
      browser: info.project.name,
      durability: 'memory',
      schema: 'zod',
      subscribers: SUBSCRIBERS,
      records: RECORDS,
      window: WINDOW,
      deliveredPerSec: f.deliveredPerSec,
      publishedPerSec: f.publishedPerSec,
      latencyMs: f.latencyMs,
      /** Time to a ready bus, including loading Zod and the contracts. */
      busReadyMs: round(result.busReadyMs),
      mainThreadMessages: result.messages,
    };
    console.log(
      `bus zod: ${f.deliveredPerSec} records/s delivered, bus ready in ${report.busReadyMs} ms`,
    );
    await write(info, 'bus-zod', report);
    expect(f.delivered).toBe(f.expected);
  });
});
