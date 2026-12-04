// Compares a gate run with a baseline (M13 Benchmark gate, decisions 6, 7, 8, 13).
//
//   node bench/gate/compare.ts <baseline.json> <current.json> [--out verdict.json]
//        [--baseline-version 0.2.0] [--accept "<metric>: <reason>"]...
//
// Exit code 0 on pass, 1 on fail (a regression, or a gated bench that crashed in a round), 2 when the two files can't be compared.
// Prints the verdict JSON (or writes it to --out). report.ts renders it.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import type { Better, GateResult, Metric } from './result.ts';

export type Budget = {
  op: 'min' | 'max';
  limit: number;
  unit: string;
  /** True once a release has met it; only then it is a floor that fails. */
  met: boolean;
  source?: string;
};

export type Rule = {
  /** A metric id; `*` matches any run of characters. */
  match: string;
  engine?: string;
  gated: boolean;
  budget?: Budget;
  /**
   * The smallest change, in the metric's unit, that can fail it (decision 18).
   * A smaller change never fails, whatever the percentage: for benches that
   * measure in whole units against a baseline near zero.
   */
  minAbsChange?: number;
  note?: string;
};

export type Budgets = { schema: 1; regressionThreshold: number; rules: Rule[] };

export type Status = 'pass' | 'fail' | 'accepted' | 'report-only' | 'missing';

export type MetricVerdict = {
  id: string;
  engine: string;
  unit: string;
  better: Better;
  gated: boolean;
  status: Status;
  baseline?: { median: number; spreadRelative: number };
  current?: { median: number; spreadRelative: number; values: number[] };
  /** Signed change of the median against the baseline, as a fraction (0.05 is +5%). */
  change?: number;
  /** How much worse the median may be before it fails: max(threshold, 2 × baseline spread). */
  allowedWorse?: number;
  /** How much worse the median is (negative when it moved the better way). */
  worse?: number;
  budget?: Budget & { currentMet: boolean };
  /** Current median over the native median, where the bench has one. */
  native?: { label: string; median: number; ratio: number };
  notes?: string[];
  /** Why it failed or was accepted. */
  reasons: string[];
};

export type Verdict = {
  schema: 1;
  pass: boolean;
  baseline: RunInfo;
  current: RunInfo;
  regressionThreshold: number;
  metrics: MetricVerdict[];
  /** Ids (with engine) that are in only one of the two runs. */
  missing: { onlyBaseline: string[]; onlyCurrent: string[] };
  /** Gated metrics that failed and the maintainer accepted: the reason is kept. */
  accepted: { metric: string; reason: string }[];
  /** `--accept` entries that matched no failing metric. */
  unusedAccepts: string[];
  /** Every bench run that failed in a round, gated or not. */
  runFailures: GateResult['failures'];
  /**
   * The run failures of benches with a gated metric (decision 16): a crash fails
   * the gate whatever the surviving rounds say, and `--accept` doesn't cover it.
   */
  crashes: GateResult['failures'];
  reports: Record<string, string>;
};

export type RunInfo = Pick<
  GateResult,
  'headSha' | 'benchCommit' | 'playwright' | 'deviceClass' | 'machine' | 'rounds' | 'finishedAt'
> & { version?: string };

export type Accept = { metric: string; reason: string };

const escape = (s: string): string => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');

export function ruleFor(budgets: Budgets, id: string, engine: string): Rule | undefined {
  return budgets.rules.find(
    (r) =>
      (r.engine === undefined || r.engine === engine) &&
      new RegExp(`^${escape(r.match)}$`).test(id),
  );
}

const keyOf = (m: { id: string; engine: string }): string => `${m.id}@${m.engine}`;

const meets = (b: Budget, value: number): boolean =>
  b.op === 'min' ? value >= b.limit : value <= b.limit;

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** `--accept` names a metric by id (every engine) or by `id@engine`. */
const accepts = (a: Accept, m: { id: string; engine: string }): boolean =>
  a.metric === m.id || a.metric === keyOf(m);

export function parseAccept(raw: string): Accept {
  const at = raw.indexOf(': ');
  const metric = at < 0 ? '' : raw.slice(0, at).trim();
  const reason = at < 0 ? '' : raw.slice(at + 2).trim();
  if (!metric || !reason) throw new Error(`--accept needs "<metric>: <reason>", got "${raw}"`);
  return { metric, reason };
}

const info = (r: GateResult, version?: string): RunInfo => ({
  headSha: r.headSha,
  benchCommit: r.benchCommit,
  playwright: r.playwright,
  deviceClass: r.deviceClass,
  machine: r.machine,
  rounds: r.rounds,
  finishedAt: r.finishedAt,
  ...(version === undefined ? {} : { version }),
});

/** Worse-by fraction of the baseline: positive when `current` is the worse way. */
export function worseBy(better: Better, baseline: number, current: number): number {
  const diff = better === 'higher' ? baseline - current : current - baseline;
  if (baseline === 0)
    return diff > 0 ? Number.POSITIVE_INFINITY : diff < 0 ? Number.NEGATIVE_INFINITY : 0;
  return diff / Math.abs(baseline);
}

function judge(
  ref: Metric,
  rule: Rule | undefined,
  threshold: number,
  base: Metric | undefined,
  cur: Metric | undefined,
  accept: readonly Accept[],
  used: Set<Accept>,
): MetricVerdict {
  const gated = rule?.gated ?? false;
  const v: MetricVerdict = {
    id: ref.id,
    engine: ref.engine,
    unit: ref.unit,
    better: ref.better,
    gated,
    status: gated ? 'pass' : 'report-only',
    reasons: [],
  };
  const notes = [
    ...new Set([
      ...(base?.notes ?? []),
      ...(cur?.notes ?? []),
      ...(rule?.note && !gated ? [rule.note] : []),
    ]),
  ];
  if (notes.length > 0) v.notes = notes;
  if (base) v.baseline = { median: base.median, spreadRelative: base.spread.relative };
  if (cur) {
    v.current = { median: cur.median, spreadRelative: cur.spread.relative, values: cur.values };
    if (cur.native && cur.native.median !== 0)
      v.native = {
        label: cur.native.label,
        median: cur.native.median,
        ratio: Math.round((cur.median / cur.native.median) * 100) / 100,
      };
  }
  if (!base || !cur) {
    v.status = 'missing';
    v.reasons.push(`not in the ${base ? 'current run' : 'baseline'}`);
    return v;
  }
  v.change =
    base.median === 0
      ? cur.median === 0
        ? 0
        : Number.POSITIVE_INFINITY
      : (cur.median - base.median) / Math.abs(base.median);
  const failures: string[] = [];
  if (gated) {
    const worse = worseBy(cur.better, base.median, cur.median);
    const allowed = Math.max(threshold, 2 * base.spread.relative);
    v.worse = worse;
    v.allowedWorse = allowed;
    const absWorse = cur.better === 'higher' ? base.median - cur.median : cur.median - base.median;
    const belowMin = rule?.minAbsChange !== undefined && absWorse < rule.minAbsChange;
    if (worse > allowed && belowMin)
      v.reasons.push(
        `${absWorse} ${cur.unit} worse, under the minimum change of ${rule?.minAbsChange} ${cur.unit} that can fail it`,
      );
    if (worse > allowed && !belowMin)
      failures.push(
        `${pct(worse)} worse than the baseline; allowed ${pct(allowed)} (the larger of ${pct(threshold)} and twice the baseline spread of ${pct(base.spread.relative)})`,
      );
  }
  if (rule?.budget) {
    const currentMet = meets(rule.budget, cur.median);
    v.budget = { ...rule.budget, currentMet };
    if (gated && rule.budget.met && !currentMet)
      failures.push(
        `budget no longer met: ${rule.budget.op === 'min' ? 'at least' : 'at most'} ${rule.budget.limit} ${rule.budget.unit}, now ${cur.median}`,
      );
  }
  if (failures.length > 0) {
    const a = accept.find((x) => accepts(x, v));
    if (a) {
      used.add(a);
      v.status = 'accepted';
      v.reasons = [...failures, `accepted by the maintainer: ${a.reason}`];
    } else {
      v.status = 'fail';
      v.reasons = failures;
    }
  }
  return v;
}

export function compare(
  baseline: GateResult,
  current: GateResult,
  budgets: Budgets,
  opts: { accept?: readonly Accept[]; baselineVersion?: string } = {},
): Verdict {
  for (const [name, r] of [
    ['baseline', baseline],
    ['current', current],
  ] as const)
    if (r.schema !== 1) throw new Error(`${name} has schema ${String(r.schema)}; expected 1`);
  if (baseline.machine !== current.machine || baseline.deviceClass !== current.deviceClass)
    throw new Error(
      `figures from different machines are never compared: baseline ${baseline.machine}/${baseline.deviceClass}, current ${current.machine}/${current.deviceClass}`,
    );
  const accept = opts.accept ?? [];
  const used = new Set<Accept>();
  const base = new Map(baseline.metrics.map((m) => [keyOf(m), m]));
  const cur = new Map(current.metrics.map((m) => [keyOf(m), m]));
  const keys = [...new Set([...cur.keys(), ...base.keys()])];
  const metrics = keys.map((k) => {
    const b = base.get(k);
    const c = cur.get(k);
    const ref = c ?? b;
    if (!ref) throw new Error(`no metric for ${k}`);
    return judge(
      ref,
      ruleFor(budgets, ref.id, ref.engine),
      budgets.regressionThreshold,
      b,
      c,
      accept,
      used,
    );
  });
  const gatedBenches = new Set(
    [...baseline.metrics, ...current.metrics]
      .filter((m) => ruleFor(budgets, m.id, m.engine)?.gated)
      .map((m) => m.bench),
  );
  const crashes = current.failures.filter((f) => gatedBenches.has(f.bench));
  return {
    schema: 1,
    pass: metrics.every((m) => m.status !== 'fail') && crashes.length === 0,
    baseline: info(baseline, opts.baselineVersion),
    current: info(current),
    regressionThreshold: budgets.regressionThreshold,
    metrics,
    missing: {
      onlyBaseline: keys.filter((k) => base.has(k) && !cur.has(k)),
      onlyCurrent: keys.filter((k) => cur.has(k) && !base.has(k)),
    },
    accepted: metrics
      .filter((m) => m.status === 'accepted')
      .map((m) => ({ metric: keyOf(m), reason: accept.find((a) => accepts(a, m))?.reason ?? '' })),
    unusedAccepts: accept.filter((a) => !used.has(a)).map((a) => a.metric),
    runFailures: current.failures,
    crashes,
    reports: current.reports,
  };
}

/** Reads a JSON file the caller types by where it goes (the files are ours: gate.json, budgets.json). */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller's annotation is the type
export function readJson<T>(path: string): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- our own files, written by run.ts and checked in
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      accept: { type: 'string', multiple: true, default: [] },
      out: { type: 'string' },
      'baseline-version': { type: 'string' },
      budgets: { type: 'string', default: new URL('./budgets.json', import.meta.url).pathname },
    },
  });
  const [basePath, curPath] = positionals;
  if (!basePath || !curPath) {
    console.error(
      'usage: node bench/gate/compare.ts <baseline.json> <current.json> [--accept "<metric>: <reason>"]...',
    );
    process.exit(2);
  }
  try {
    const baseline: GateResult = readJson(basePath);
    const current: GateResult = readJson(curPath);
    const budgets: Budgets = readJson(values.budgets);
    const verdict = compare(baseline, current, budgets, {
      accept: values.accept.map(parseAccept),
      baselineVersion: values['baseline-version'] ?? basename(basePath, '.json'),
    });
    const text = `${JSON.stringify(verdict, null, 2)}\n`;
    if (values.out) writeFileSync(values.out, text);
    else process.stdout.write(text);
    process.exit(verdict.pass ? 0 : 1);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  }
}
