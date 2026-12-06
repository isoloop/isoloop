// The hidden-tab check page (bench/hidden-tab/README.md). One publisher isolate
// publishes about 100 records a second to a memory topic, one subscriber isolate
// receives them, with the default delivery pacing. The subscriber stamps each
// arrival; the page computes gaps and delays from the stamps, so a throttled
// page timer can't distort them.
import busWorker from '@isoloop/bus/worker?worker&url';
import { createKernel, type KernelConfig } from '@isoloop/host';
import runtimeWorker from '@isoloop/runtime/worker?worker&url';

type List = NonNullable<KernelConfig['contracts']>['list'];

const PUBLISH_EVERY_MS = 10;
const SLOW_MS = 100;
const MAX_SAMPLES = 200_000;

const CONTRACTS = `
const any = { '~standard': { version: 1, vendor: 'hidden-tab', validate: (value) => ({ value }) } };
const topics = [
  { name: 'ht.v1', schema: any, retention: { kind: 'last-n', n: 1000 } },
  { name: 'ht.stats.v1', schema: any, retention: { kind: 'last-n', n: 1000 } },
];
export default { '~isoloop': 'contracts', topics, get: (n) => topics.find((t) => t.name === n) };
`;

// Publishes one record per PUBLISH_EVERY_MS from a worker timer, stamped with an absolute time.
const PUBLISHER = `
const tp = { name: 'ht.v1' };
const abs = () => performance.timeOrigin + performance.now();
export default {
  start(ctx) {
    let seq = 0;
    setInterval(() => void ctx.bus.publish(tp, { seq: seq++, sentAt: abs() }), ${PUBLISH_EVERY_MS});
  },
};
`;

// Receives them and reports [seq, sentAt, arrivedAt] triples to the page, in batches.
const SUBSCRIBER = `
const tp = { name: 'ht.v1' };
const stats = { name: 'ht.stats.v1' };
const abs = () => performance.timeOrigin + performance.now();
export default {
  start(ctx) {
    let batch = [];
    let lastFlush = 0;
    const flush = () => {
      if (batch.length === 0) return;
      const flat = batch;
      batch = [];
      lastFlush = abs();
      void ctx.bus.publish(stats, { flat });
    };
    ctx.bus.subscribe(tp, (r) => {
      const now = abs();
      batch.push(r.value.seq, r.value.sentAt, now);
      if (now - lastFlush > 200) flush();
    }, { from: 'latest' });
    setInterval(flush, 500);
  },
};
`;

type Sample = { seq: number; sent: number; arrived: number };
type Span = { start: number; end: number | undefined };

const blob = (code: string): string =>
  URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));

const abs = (): number => performance.timeOrigin + performance.now();
const samples: Sample[] = [];
/** Intervals, as absolute times, in which the page was hidden. */
const hiddenSpans: Span[] = [];
const pageStart = abs();
let visibleSince = pageStart;
/** Records published per second in each visible stretch that preceded a hidden span. */
const visibleBefore = new Map<Span, number>();

const byId = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`missing #${id}`);
  return el;
};
const ms = (x: number): string => `${Math.round(x).toLocaleString('en')} ms`;

const sentRate = (from: number, to: number): number => {
  if (to - from < 500) return Number.NaN;
  let n = 0;
  for (const s of samples) if (s.sent >= from && s.sent < to) n++;
  return n / ((to - from) / 1000);
};
const perSec = (x: number): string => (Number.isNaN(x) ? 'n/a' : x.toFixed(0));

type Stats = { gap: number; delay: number; slow: number; count: number };

/** Gaps between consecutive arrivals in [from, to], delays of those records. */
const analyse = (from: number, to: number, tail: boolean): Stats => {
  let gap = 0;
  let delay = 0;
  let slow = 0;
  let count = 0;
  let prev: number | undefined;
  for (const s of samples) {
    if (s.arrived < from || s.arrived > to) continue;
    count++;
    const d = s.arrived - s.sent;
    delay = Math.max(delay, d);
    if (d > SLOW_MS) slow++;
    if (prev !== undefined) gap = Math.max(gap, s.arrived - prev);
    prev = s.arrived;
  }
  // Nothing arrived since the last record: the open gap counts.
  if (tail) gap = Math.max(gap, to - (prev ?? from));
  return { gap, delay, slow, count };
};

const render = (): void => {
  const now = abs();
  byId('vis').textContent = document.visibilityState;
  const s = analyse(now - 5000, now, now - pageStart > 5000);
  byId('rate').textContent = perSec(s.count / 5);
  byId('gap').textContent = s.count === 0 && now - pageStart < 3000 ? '...' : ms(s.gap);
  byId('delay').textContent = s.count === 0 ? '...' : ms(s.delay);

  const rows = byId('rows');
  rows.replaceChildren();
  for (const span of hiddenSpans.toReversed()) {
    if (span.end === undefined) continue;
    const a = analyse(span.start, span.end, false);
    const tr = document.createElement('tr');
    const cells = [
      `${((span.end - span.start) / 1000).toFixed(1)} s`,
      perSec(sentRate(span.start, span.end)),
      perSec(visibleBefore.get(span) ?? Number.NaN),
      ms(a.gap),
      ms(a.delay),
      `${a.slow} of ${a.count}`,
    ];
    for (const text of cells) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.append(td);
    }
    rows.append(tr);
  }
  const any = hiddenSpans.some((x) => x.end !== undefined);
  byId('log').hidden = !any;
  byId('empty').hidden = any;
  document.body.dataset['records'] = String(samples.length);
};

const onVisibility = (): void => {
  const t = abs();
  if (document.visibilityState === 'hidden') {
    const span: Span = { start: t, end: undefined };
    // The 2 s after a page load or return are warm-up; skip them in the "before" rate.
    visibleBefore.set(span, sentRate(visibleSince + 2000, t));
    hiddenSpans.push(span);
  } else {
    const open = hiddenSpans.at(-1);
    if (open !== undefined && open.end === undefined) open.end = t;
    visibleSince = t;
  }
  render();
};

async function main(): Promise<void> {
  byId('meta').textContent =
    `${navigator.userAgent} · isoloop ${ISOLOOP_COMMIT} · default bus delivery`;
  const contractsUrl = blob(CONTRACTS);
  const mod: unknown = await import(/* @vite-ignore */ contractsUrl);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the module's default export is the contracts list written above
  const list = (mod as { default: List }).default;
  const kernel = createKernel({
    contracts: { url: contractsUrl, list },
    workers: { isolateBootstrap: `${runtimeWorker}#isoloop-entry`, bus: busWorker },
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the topic's types live in the contracts module, which is a blob here
  const statsTopic = { name: 'ht.stats.v1' } as Parameters<typeof kernel.subscribe>[0];
  kernel.subscribe(statsTopic, (rec) => {
    const v: unknown = rec.value;
    if (typeof v !== 'object' || v === null || !('flat' in v) || !Array.isArray(v.flat)) return;
    const flat: unknown[] = v.flat;
    for (let i = 0; i + 2 < flat.length; i += 3)
      samples.push({
        seq: Number(flat[i]),
        sent: Number(flat[i + 1]),
        arrived: Number(flat[i + 2]),
      });
    if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
  });
  const grants = { publish: ['ht.v1', 'ht.stats.v1'], subscribe: ['ht.v1', 'ht.stats.v1'] };
  kernel.spawn({ id: 'subscriber', src: blob(SUBSCRIBER), grants });
  kernel.spawn({ id: 'publisher', src: blob(PUBLISHER), grants });
  document.addEventListener('visibilitychange', onVisibility);
  if (document.visibilityState === 'hidden') onVisibility();
  setInterval(render, 250);
  render();
  document.body.dataset['ready'] = 'true';
}

void main();
