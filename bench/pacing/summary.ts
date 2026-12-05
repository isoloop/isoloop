/* oxlint-disable typescript/no-unsafe-type-assertion -- reads JSON this folder's run.sh and probe.ts wrote */
/*
 * summary.md for M10 Bus pacing task 5: medians over the rounds, with the
 * lowest and highest round, per app, engine and build (before = the web
 * commit as pinned, after = @isoloop/* linked to the isoloop commit under
 * test). Reads what run.sh wrote:
 *
 *   node bench/pacing/summary.ts <results dir> > summary.md
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [DIR = 'results'] = process.argv.slice(2);

type Row = Record<string, unknown>;
type Metrics = {
  topics?: { recordsPerSec: number }[];
  subscriptions?: {
    consumer: string;
    topic: string;
    deliveriesPerSec?: number;
    recordsPerDelivery?: number;
  }[];
  ports?: Record<string, number | string>[];
};
type Probe = { metrics: Metrics[]; messaging: Record<string, number> | null };

const read = (f: string): unknown => JSON.parse(readFileSync(f, 'utf8'));
const rounds = (build: string): string[] => {
  if (!existsSync(join(DIR, build))) return [];
  const rs = readdirSync(join(DIR, build)).filter((d) => /^r\d+$/.test(d));
  rs.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  return rs;
};

const median = (xs: number[]): number => {
  const s = [...xs];
  s.sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? NaN) : ((s[m - 1] ?? NaN) + (s[m] ?? NaN)) / 2;
};
const fmt = (x: number, digits = 0): string =>
  Number.isFinite(x)
    ? x.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '–';
/** "median [lowest–highest]" over the rounds. */
const cell = (xs: number[], digits = 0): string =>
  xs.length === 0
    ? '–'
    : `${fmt(median(xs), digits)} [${fmt(Math.min(...xs), digits)}–${fmt(Math.max(...xs), digits)}]`;

/** One comparison figure per round, for an app's isoloop:matched run on one engine. */
function compareFigure(build: string, app: string, engine: string, key: string): number[] {
  const out: number[] = [];
  for (const r of rounds(build)) {
    const dir = join(DIR, build, r, `${app}-compare`, engine);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.startsWith('isoloop-matched'))) {
      const v = (read(join(dir, f)) as Row)[key];
      if (typeof v === 'number') out.push(v);
    }
  }
  return out;
}

const mean = (xs: number[]): number =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;

/** One probe figure per round, averaged over the window's metrics samples. */
function probeFigure(
  build: string,
  app: string,
  engine: string,
  f: (m: Metrics, p: Probe) => number | undefined,
): number[] {
  const out: number[] = [];
  for (const r of rounds(build)) {
    const file = join(DIR, build, r, 'probe', `${app}-${engine}.json`);
    if (!existsSync(file)) continue;
    const p = read(file) as Probe;
    const xs = p.metrics.map((m) => f(m, p)).filter((x): x is number => typeof x === 'number');
    if (xs.length) out.push(mean(xs));
  }
  return out;
}

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const PORT_TYPES = ['deliver', 'publish', 'publishes', 'result', 'results'] as const;
const isHost = (id: string): boolean => id.startsWith('isoloop:host');
/** Plant's widgets: `T<n>-<widget>`. */
const plantVisual = (consumer: string): boolean => /^T\d-/.test(consumer);
/** Markets' headless isolates; every other consumer is a widget. */
const marketsHeadless = (consumer: string): boolean =>
  /^(engine-|aggregator|alerts$|replay|filters|isoloop:host)/.test(consumer);
const visual = (app: string) => (c: string) =>
  app === 'plant' ? plantVisual(c) : !marketsHeadless(c);

const lines: string[] = [];
const out = (s = ''): void => void lines.push(s);

out('# M10 Bus pacing task 5: plant and markets, before and after');
out();
out(
  `Medians over ${rounds('before').length} and ${rounds('after').length} rounds (before, after), with the lowest and highest round in brackets. \`isoloop:matched\`; plant at 5 kHz, markets at size normal.`,
);
out();
if (existsSync(join(DIR, 'failures.txt')))
  out(
    `Steps that failed twice: ${readFileSync(join(DIR, 'failures.txt'), 'utf8').trim().split('\n').join('; ')}`,
  );

const ENGINES: Record<string, string[]> = {
  plant: ['chromium', 'firefox', 'webkit'],
  markets: ['chromium', 'firefox'],
};
const PROBE_ENGINES = ['chromium', 'firefox', 'webkit'];

const FIGURES: [string, string, number][] = [
  ['rendererCpuPct', 'CPU, all renderer threads (%)', 1],
  ['mainThreadCpuPct', 'Main-thread CPU (%)', 1],
  ['typingMedianMs', 'Typing, input to paint (median of 5, ms)', 0],
  ['framesLate', 'Late frames (of ~600)', 0],
  ['frameP95Ms', 'Frame time p95 (ms)', 1],
  ['firstDataMs', 'First data (ms)', 0],
  ['recoveryMs', 'Recovery after a 3 s block (ms)', 0],
];

for (const app of ['plant', 'markets']) {
  out(`## ${app}`);
  out();
  out('### The app (compare:pairs)');
  out();
  for (const engine of ENGINES[app] ?? []) {
    const rows = FIGURES.map(([key, label, digits]) => {
      const b = compareFigure('before', app, engine, key);
      const a = compareFigure('after', app, engine, key);
      return b.length || a.length ? `| ${label} | ${cell(b, digits)} | ${cell(a, digits)} |` : '';
    }).filter(Boolean);
    if (rows.length === 0) continue;
    out(`**${engine}**`);
    out();
    out('| Figure | Before | After |');
    out('| --- | --- | --- |');
    for (const row of rows) out(row);
    out();
  }
  out('### The bus (probe)');
  out();
  for (const engine of PROBE_ENGINES) {
    const rows: [string, (m: Metrics, p: Probe) => number | undefined, number, boolean][] = [
      [
        'Records appended to the bus /s (load)',
        (m) => sum((m.topics ?? []).map((t) => t.recordsPerSec)),
        0,
        true,
      ],
      [
        'Port messages /s, Chromium trace (`MessagePort::Accept`)',
        (_m, p) => p.messaging?.['MessagePort::Accept'],
        0,
        true,
      ],
      ...PORT_TYPES.map(
        (t) =>
          [
            `Bus port messages /s: \`${t}\``,
            (m: Metrics) => (m.ports ? sum(m.ports.map((p) => Number(p[t] ?? 0))) : undefined),
            0,
            false,
          ] as [string, (m: Metrics, p: Probe) => number | undefined, number, boolean],
      ),
      [
        'Of those, on host ports (`kernel.subscribe`, all types)',
        (m) =>
          m.ports
            ? sum(
                m.ports
                  .filter((p) => isHost(String(p['isolate'])))
                  .flatMap((p) => PORT_TYPES.map((t) => Number(p[t] ?? 0))),
              )
            : undefined,
        0,
        false,
      ],
      [
        'Deliveries /s to widgets',
        (m) => {
          const s = (m.subscriptions ?? []).filter(
            (x) => visual(app)(x.consumer) && x.deliveriesPerSec !== undefined,
          );
          return s.length ? sum(s.map((x) => x.deliveriesPerSec ?? 0)) : undefined;
        },
        0,
        false,
      ],
      [
        'Records per delivery to widgets (weighted by deliveries)',
        (m) => {
          const s = (m.subscriptions ?? []).filter(
            (x) => visual(app)(x.consumer) && (x.deliveriesPerSec ?? 0) > 0,
          );
          const d = sum(s.map((x) => x.deliveriesPerSec ?? 0));
          return d > 0
            ? sum(s.map((x) => (x.deliveriesPerSec ?? 0) * (x.recordsPerDelivery ?? 0))) / d
            : undefined;
        },
        2,
        false,
      ],
      [
        'Widget subscriptions over 60 deliveries/s with < 2 records each',
        (m) =>
          m.subscriptions?.some((x) => x.deliveriesPerSec !== undefined)
            ? m.subscriptions.filter(
                (x) =>
                  visual(app)(x.consumer) &&
                  (x.deliveriesPerSec ?? 0) > 60 &&
                  (x.recordsPerDelivery ?? 0) < 2,
              ).length
            : undefined,
        1,
        false,
      ],
    ];
    const have = rows.some(
      ([, f]) =>
        probeFigure('after', app, engine, f).length || probeFigure('before', app, engine, f).length,
    );
    if (!have) continue;
    out(`**${engine}**`);
    out();
    out('| Figure | Before | After |');
    out('| --- | --- | --- |');
    for (const [label, f, digits] of rows) {
      const b = probeFigure('before', app, engine, f);
      const a = probeFigure('after', app, engine, f);
      if (b.length || a.length) out(`| ${label} | ${cell(b, digits)} | ${cell(a, digits)} |`);
    }
    out();
  }
  // The busiest subscriptions after, for the trigger in decision 3.
  const busy = new Map<string, { d: number[]; r: number[] }>();
  for (const r of rounds('after')) {
    const file = join(DIR, 'after', r, 'probe', `${app}-chromium.json`);
    if (!existsSync(file)) continue;
    const p = read(file) as Probe;
    const last = p.metrics.at(-1);
    for (const s of last?.subscriptions ?? []) {
      const k = `${s.consumer} ← ${s.topic}`;
      const e = busy.get(k) ?? { d: [], r: [] };
      e.d.push(s.deliveriesPerSec ?? 0);
      e.r.push(s.recordsPerDelivery ?? 0);
      busy.set(k, e);
    }
  }
  const all = [...busy.entries()];
  all.sort((x, y) => median(y[1].d) - median(x[1].d));
  const top = all.slice(0, 12);
  if (top.length) {
    out('**The 12 busiest subscriptions after, Chromium (last sample of the window)**');
    out();
    out('| Subscription | Deliveries /s | Records per delivery |');
    out('| --- | --- | --- |');
    for (const [k, e] of top) out(`| ${k} | ${cell(e.d)} | ${cell(e.r, 2)} |`);
    out();
  }
}

process.stdout.write(`${lines.join('\n')}\n`);
