// Renders a compare.ts verdict as the PR comment (M13 Benchmark gate, decision 12):
// findings first, then one table, then the codec report and per-round values
// folded. Each row reads figure, budget, change against the baseline, native
// ratio last. Wording states numbers; it never rates them.
//
//   node bench/gate/report.ts <verdict.json>     prints the markdown
import { type MetricVerdict, readJson, type Verdict } from './compare.ts';

const num = (x: number): string =>
  x.toLocaleString('en-US', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 1 });
const withUnit = (x: number, unit: string): string => `${num(x)} ${unit}`;
const signed = (x: number): string =>
  Number.isFinite(x) ? `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%` : 'n/a';
const name = (m: MetricVerdict): string => `${m.id} (${m.engine})`;

function budgetCell(m: MetricVerdict): string {
  const b = m.budget;
  if (!b) return 'none';
  const state = b.currentMet ? 'met' : 'not met';
  const floor = b.met ? 'a floor' : 'not yet a floor';
  return `${b.op === 'min' ? 'at least' : 'at most'} ${withUnit(b.limit, b.unit)}: ${state} (${floor})`;
}

// The sign alone doesn't say which way is worse: lower is worse for
// throughput, higher for latency, memory and start-up.
function direction(m: MetricVerdict): string {
  const change = m.change ?? 0;
  if (change === 0 || !Number.isFinite(change)) return '';
  const worse = m.better === 'higher' ? change < 0 : change > 0;
  return worse ? ' (worse)' : ' (better)';
}

const changeCell = (m: MetricVerdict): string =>
  m.change === undefined ? 'no baseline figure' : `${signed(m.change)}${direction(m)}`;

const nativeCell = (m: MetricVerdict): string =>
  m.native ? `${m.native.ratio}× ${m.native.label} (${withUnit(m.native.median, m.unit)})` : '';

const figureCell = (m: MetricVerdict): string =>
  m.current ? withUnit(m.current.median, m.unit) : 'not measured';

const verdictCell = (m: MetricVerdict): string =>
  ({
    pass: '',
    fail: 'fail',
    accepted: 'accepted',
    'report-only': 'report only',
    missing: 'missing',
  })[m.status];

export function render(v: Verdict): string {
  const out: string[] = [];
  const c = v.current;
  const b = v.baseline;
  out.push(
    `**bench-gate: ${v.pass ? 'pass' : 'fail'}** on \`${c.headSha.slice(0, 9)}\`, against ${b.version ?? `baseline ${b.headSha.slice(0, 9)}`}. ` +
      `Playwright ${c.playwright}, device class ${c.deviceClass}, ${c.rounds} rounds, median shown.`,
    '',
  );

  const findings: string[] = [];
  for (const m of v.metrics.filter((x) => x.status === 'fail'))
    findings.push(`- ${name(m)}: ${figureCell(m)}, ${m.reasons.join('; ')}.`);
  for (const a of v.accepted)
    findings.push(`- ${a.metric}: accepted by the maintainer: ${a.reason}`);
  const gated = v.metrics.filter((m) => m.gated && m.budget);
  const unmet = gated.filter((m) => m.budget && !m.budget.currentMet);
  if (unmet.length > 0)
    findings.push(
      `- ${unmet.length} of ${gated.length} budgeted figures are outside their budget; none fails until a release has met it.`,
    );
  if (v.missing.onlyBaseline.length > 0)
    findings.push(`- In the baseline only: ${v.missing.onlyBaseline.join(', ')}.`);
  if (v.missing.onlyCurrent.length > 0)
    findings.push(`- In this run only: ${v.missing.onlyCurrent.join(', ')}.`);
  for (const f of v.crashes)
    findings.push(
      `- Bench \`${f.bench}\` crashed in round ${f.round} (exit ${f.exitCode ?? 'signal'}), which fails the gate; its figures miss that round.`,
    );
  for (const f of v.runFailures.filter((x) => !v.crashes.includes(x)))
    findings.push(
      `- Bench \`${f.bench}\` failed in round ${f.round} (exit ${f.exitCode ?? 'signal'}); its figures miss that round.`,
    );
  for (const u of v.unusedAccepts)
    findings.push(`- \`--accept\` for ${u} matched no failing metric.`);
  if (c.benchCommit !== b.benchCommit)
    findings.push(
      `- Bench code differs: baseline at \`${b.benchCommit.slice(0, 9)}\`, this run at \`${c.benchCommit.slice(0, 9)}\`.`,
    );
  out.push(
    ...(findings.length > 0 ? findings : ['- No gated figure moved past its allowance.']),
    '',
  );

  const rows = v.metrics.filter((m) => m.gated || m.status === 'missing');
  out.push(
    '| Metric | Figure | Budget | Change | Native | |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const m of rows)
    out.push(
      `| ${name(m)} | ${figureCell(m)} | ${budgetCell(m)} | ${changeCell(m)} | ${nativeCell(m)} | ${verdictCell(m)} |`,
    );
  out.push('');

  out.push('<details><summary>Report-only figures, codec and per-round values</summary>', '');
  const only = v.metrics.filter((m) => !m.gated && m.status !== 'missing');
  if (only.length > 0) {
    out.push('| Metric | Figure | Change | Native | Note |', '| --- | --- | --- | --- | --- |');
    for (const m of only)
      out.push(
        `| ${name(m)} | ${figureCell(m)} | ${changeCell(m)} | ${nativeCell(m)} | ${(m.notes ?? []).join('; ')} |`,
      );
    out.push('');
  }
  for (const [k, text] of Object.entries(v.reports))
    out.push(`Report: ${k}`, '', '```', text.trim(), '```', '');
  out.push('Per-round values (baseline spread in brackets):', '');
  for (const m of v.metrics.filter((x) => x.current))
    out.push(
      `- ${name(m)}: ${(m.current?.values ?? []).map(num).join(', ')}` +
        (m.baseline
          ? ` (baseline ${num(m.baseline.median)}, spread ${(m.baseline.spreadRelative * 100).toFixed(1)}%)`
          : ''),
    );
  out.push('', '</details>', '');
  return out.join('\n');
}

if (import.meta.main) {
  const path = process.argv[2];
  if (!path) {
    console.error('usage: node bench/gate/report.ts <verdict.json>');
    process.exit(2);
  }
  const verdict: Verdict = readJson(path);
  process.stdout.write(render(verdict));
}
