// The M13 benchmark gate's runner (docs/plans/m13-benchmark-gate.md). It runs
// the gated benches as they are (pnpm bench:<name>) in interleaved rounds,
// reads what each writes to bench-results/, and writes one GateResult
// (result.ts). Pass or fail against budgets and the baseline is decided
// elsewhere; this only measures.
//
//   node bench/gate/run.ts                    5 rounds, writes gate-results/gate.json
//   node bench/gate/run.ts --rounds 1         a smoke run
//   node bench/gate/run.ts --only throughput,memory --out x.json
//   node bench/gate/run.ts --no-codec         skip the report-only codec run
//
// Each round runs every bench once, starting one bench later than the round
// before, so no bench always runs first or last. Throughput runs on all three
// engines here (BENCH_ENGINES=all); memory is Chromium only, as its API is;
// pools runs one sample per round (GATE_RUNS=1). A bench that fails in a round
// is recorded in `failures` and its metrics miss that round. After each bench
// its raw bench-results/ files are copied to archive/r<round>/<bench>/ beside
// the --out file (archive.ts), so reported-only files (the throughput matrix)
// outlive the clearing before the next bench.
//
// Environment: GATE_MACHINE (default `dev`), GATE_DEVICE_CLASS (default
// `dev`), GATE_HEAD_SHA and GATE_BENCH_COMMIT (default: from git; required
// where the code came without .git, as on the bench machine).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { archiveResults } from './archive.ts';
import { samplesFrom, summarise, type Sample } from './extract.ts';
import type { GateResult, RunFailure } from './result.ts';

const BENCHES = ['throughput', 'click-to-paint', 'memory', 'pools'] as const;
const RESULTS = 'bench-results';

const { values: args } = parseArgs({
  options: {
    rounds: { type: 'string', default: '5' },
    out: { type: 'string', default: 'gate-results/gate.json' },
    only: { type: 'string' },
    'no-codec': { type: 'boolean', default: false },
  },
});
const rounds = Number(args.rounds);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error(`--rounds: ${args.rounds}`);
const benches = args.only ? BENCHES.filter((b) => args.only?.split(',').includes(b)) : [...BENCHES];

const env = {
  ...process.env,
  BENCH_ENGINES: 'all',
  GATE_RUNS: '1',
  // Playwright: no reused dev server, so each run builds what it measures.
  CI: '1',
};

const git = (...a: string[]): string => {
  const r = spawnSync('git', a, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
};
const headSha = process.env['GATE_HEAD_SHA'] ?? git('rev-parse', 'HEAD');
const benchCommit =
  process.env['GATE_BENCH_COMMIT'] ?? git('log', '-1', '--format=%H', '--', 'bench');
if (!headSha || !benchCommit)
  throw new Error('no git here: set GATE_HEAD_SHA and GATE_BENCH_COMMIT');

function readResults(): Map<string, unknown> {
  const files = new Map<string, unknown>();
  let names: string[] = [];
  try {
    names = readdirSync(RESULTS);
  } catch {
    return files;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      files.set(name, JSON.parse(readFileSync(`${RESULTS}/${name}`, 'utf8')));
    } catch {
      // A half-written file from a failed run: skipped, the failure is recorded.
    }
  }
  return files;
}

const perRound: Sample[][] = [];
const failures: RunFailure[] = [];
for (let r = 0; r < rounds; r++) {
  const samples: Sample[] = [];
  for (let i = 0; i < benches.length; i++) {
    const bench = benches[(i + r) % benches.length] ?? benches[0];
    if (!bench) continue;
    console.log(`== gate round ${r + 1}/${rounds}: ${bench}`);
    rmSync(RESULTS, { recursive: true, force: true });
    const run = spawnSync('pnpm', [`bench:${bench}`], { stdio: 'inherit', env });
    if (run.status !== 0) failures.push({ bench, round: r + 1, exitCode: run.status });
    archiveResults(RESULTS, args.out, r + 1, bench);
    samples.push(...samplesFrom(readResults()));
  }
  perRound.push(samples);
}

const reports: Record<string, string> = {};
if (!args['no-codec'] && !args.only) {
  console.log('== gate: codec (report only)');
  const run = spawnSync('pnpm', ['bench:codec'], { encoding: 'utf8', env });
  // oxlint-disable-next-line no-control-regex -- strips the terminal colours from the report
  reports['codec'] = `${run.stdout}${run.stderr}`.replace(/\u001b\[[0-9;]*m/g, '');
  if (run.status !== 0) failures.push({ bench: 'codec', round: 0, exitCode: run.status });
}

const pkg: unknown = JSON.parse(
  readFileSync(createRequire(import.meta.url).resolve('playwright/package.json'), 'utf8'),
);
const playwright =
  typeof pkg === 'object' && pkg !== null && 'version' in pkg && typeof pkg.version === 'string'
    ? pkg.version
    : 'unknown';
const result: GateResult = {
  schema: 1,
  finishedAt: new Date().toISOString(),
  headSha,
  benchCommit,
  playwright,
  node: process.version,
  deviceClass: process.env['GATE_DEVICE_CLASS'] ?? 'dev',
  machine: process.env['GATE_MACHINE'] ?? 'dev',
  rounds,
  metrics: summarise(perRound),
  reports,
  failures,
};
mkdirSync(dirname(args.out), { recursive: true });
writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`);
console.log(
  `== gate: ${result.metrics.length} metrics, ${failures.length} failed runs → ${args.out}`,
);
process.exitCode = failures.length > 0 ? 1 : 0;
