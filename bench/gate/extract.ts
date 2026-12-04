// Reads the JSON the existing benches write to bench-results/ and turns one
// round's files into samples, then folds the rounds into metrics. Pure, so
// gate.test.ts checks it without running a browser. The benches' measurements
// aren't changed here: only their output is read.
import type { Better, Metric } from './result.ts';

/** One figure from one round. */
export type Sample = {
  id: string;
  bench: string;
  engine: string;
  unit: string;
  better: Better;
  value: number;
  native?: { label: string; value: number };
  notes?: string[];
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (o: unknown, ...path: string[]): number | undefined => {
  let v: unknown = o;
  for (const k of path) v = isRecord(v) ? v[k] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};
const str = (o: unknown, k: string): string | undefined =>
  isRecord(o) && typeof o[k] === 'string' ? o[k] : undefined;

type Push = (s: Sample) => void;
const pusher =
  (out: Sample[]): Push =>
  (s) => {
    if (Number.isFinite(s.value)) out.push(s);
  };

/** `bus-throughput-<durability>-<engine>.json` */
function throughput(name: string, json: unknown, push: Push): void {
  const m = /^bus-throughput-(\w+)-(\w+)\.json$/.exec(name);
  if (!m) return;
  const [, durability = '', engine = ''] = m;
  const storage = str(json, 'storage');
  const notes = storage === undefined ? undefined : [`storage: ${storage}`];
  const base = { bench: 'throughput', engine, ...(notes ? { notes } : {}) };
  const delivered = num(json, 'deliveredPerSec');
  if (delivered !== undefined)
    push({
      ...base,
      id: `throughput.${durability}.deliveredPerSec`,
      unit: 'records/s',
      better: 'higher',
      value: delivered,
    });
  const p95 = num(json, 'latencyMs', 'p95');
  if (p95 !== undefined)
    push({
      ...base,
      id: `throughput.${durability}.latencyP95`,
      unit: 'ms',
      better: 'lower',
      value: p95,
    });
}

/** `click-to-paint-<engine>-<variant>.json`; the main-thread run is the native side. */
function clickToPaint(name: string, json: unknown, push: Push): void {
  const m = /^click-to-paint-(\w+)-(\w+)\.json$/.exec(name);
  if (!m) return;
  const [, engine = '', variant = ''] = m;
  const isolate = num(json, 'isolate', 'p95');
  const main = num(json, 'main', 'p95');
  const overhead = num(json, 'overhead', 'p95');
  if (isolate !== undefined)
    push({
      id: `click-to-paint.${variant}.p95`,
      bench: 'click-to-paint',
      engine,
      unit: 'ms',
      better: 'lower',
      value: isolate,
      ...(main === undefined ? {} : { native: { label: 'main thread', value: main } }),
    });
  if (overhead !== undefined)
    push({
      id: `click-to-paint.${variant}.overheadP95`,
      bench: 'click-to-paint',
      engine,
      unit: 'ms',
      better: 'lower',
      value: overhead,
    });
}

/** `memory-per-isolate.json`: Chromium only (measureUserAgentSpecificMemory). */
function memory(name: string, json: unknown, push: Push): void {
  if (name !== 'memory-per-isolate.json') return;
  const results = isRecord(json) ? json['results'] : undefined;
  if (!isRecord(results)) return;
  for (const [kind, r] of Object.entries(results)) {
    const v = num(r, 'medianMB');
    if (v !== undefined)
      push({
        id: `memory.${kind}.perIsolateMB`,
        bench: 'memory',
        engine: 'chromium',
        unit: 'MB',
        better: 'lower',
        value: v,
      });
  }
}

/** `pools.json`: run with GATE_RUNS=1, so each round's summary is that round's sample. */
function pools(name: string, json: unknown, push: Push): void {
  if (name !== 'pools.json') return;
  const summary = isRecord(json) ? json['summary'] : undefined;
  if (!isRecord(summary)) return;
  for (const [engine, s] of Object.entries(summary)) {
    for (const [key, unit] of [
      ['startMs', 'ms'],
      ['pssMB', 'MB'],
    ] as const) {
      const pooled = num(s, 'pooled', key);
      const own = num(s, 'own', key);
      if (pooled !== undefined)
        push({
          id: `pools.pooled.${key}`,
          bench: 'pools',
          engine,
          unit,
          better: 'lower',
          value: pooled,
          ...(own === undefined ? {} : { native: { label: 'own workers', value: own } }),
        });
    }
  }
}

/** Samples from one round's bench-results files, by file name. */
export function samplesFrom(files: Map<string, unknown>): Sample[] {
  const out: Sample[] = [];
  const push = pusher(out);
  for (const [name, json] of files) {
    throughput(name, json, push);
    clickToPaint(name, json, push);
    memory(name, json, push);
    pools(name, json, push);
  }
  return out;
}

export const median = (xs: readonly number[]): number => {
  const s = [...xs];
  s.sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const hi = s[mid] ?? Number.NaN;
  return s.length % 2 ? hi : ((s[mid - 1] ?? Number.NaN) + hi) / 2;
};

const round2 = (x: number): number => Math.round(x * 100) / 100;

/** Folds every round's samples into one metric per id and engine, in first-seen order. */
export function summarise(rounds: readonly Sample[][]): Metric[] {
  const byKey = new Map<
    string,
    { first: Sample; values: number[]; native: number[]; notes: Set<string> }
  >();
  for (const samples of rounds) {
    for (const s of samples) {
      const key = `${s.id}\0${s.engine}`;
      const entry = byKey.get(key) ?? { first: s, values: [], native: [], notes: new Set() };
      entry.values.push(s.value);
      if (s.native) entry.native.push(s.native.value);
      for (const n of s.notes ?? []) entry.notes.add(n);
      byKey.set(key, entry);
    }
  }
  return [...byKey.values()].map(({ first, values, native, notes }) => {
    const med = median(values);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const metric: Metric = {
      id: first.id,
      bench: first.bench,
      engine: first.engine,
      unit: first.unit,
      better: first.better,
      values,
      median: round2(med),
      spread: {
        min,
        max,
        range: round2(max - min),
        relative: med === 0 ? 0 : Math.round(((max - min) / Math.abs(med)) * 1000) / 1000,
      },
    };
    if (first.native && native.length > 0)
      metric.native = { label: first.native.label, values: native, median: round2(median(native)) };
    if (notes.size > 0) metric.notes = [...notes];
    return metric;
  });
}
