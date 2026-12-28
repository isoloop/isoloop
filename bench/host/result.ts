/*
 * The host bench's result files. As a reporter (playwright.config.ts) this
 * replaces each engine's file before anything is measured, so what an earlier
 * run left can't pass for this one, whichever way this one ends. host.spec.ts
 * then writes it after every round, and marks it finished after the last.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { FullConfig, Reporter, Suite } from '@playwright/test/reporter';

export type Result = {
  variant: string;
  engine: string;
  /** The commit measured, with `-dirty` when tracked files had changes. */
  commit: string;
  /** When the run started, for all its engines. */
  started: string;
  /** False until the last round is done: the figures are then of the rounds so far. */
  finished: boolean;
  roundsAsked: number;
  /** The browser's version. */
  version?: string;
  failed: string[];
  metrics: { metric: string; perSecond: number; rounds: number[] }[];
};

export const ROUNDS = Number(process.env['BENCH_ROUNDS'] || '5');
/** Which build a run measured, for comparing two. */
const VARIANT = process.env['BENCH_VARIANT'] || 'main';
const fileOf = (engine: string): string => `bench-results/host-${VARIANT}-${engine}.json`;

export const readResult = (engine: string): Result =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- written below
  JSON.parse(readFileSync(fileOf(engine), 'utf8')) as Result;

/** Writes a round's figures, unless a later run has replaced the file. */
export function updateResult(result: Result): void {
  if (readResult(result.engine).started !== result.started)
    throw new Error(`host bench: a later run has taken ${fileOf(result.engine)}`);
  writeResult(result);
}

/** Writes the whole file or, when stopped halfway, leaves the one before it. */
function writeResult(result: Result): void {
  const file = fileOf(result.engine);
  mkdirSync('bench-results', { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(result, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** `BENCH_COMMIT` where there's no git, as in server-run.sh's container. */
const commit = (): string =>
  process.env['BENCH_COMMIT'] ||
  execFileSync('git', ['describe', '--always', '--dirty', '--abbrev=40', '--exclude=*'], {
    encoding: 'utf8',
  }).trim();

export default class MarkUnfinished implements Reporter {
  onBegin(config: FullConfig, run: Suite): void {
    const chosen = run.suites.flatMap((s) => s.project()?.name ?? []);
    // None when the page's server didn't start: this run then has no figures for any.
    const engines = chosen.length > 0 ? chosen : config.projects.map((p) => p.name);
    const head = { commit: commit(), started: new Date().toISOString() };
    for (const engine of engines)
      writeResult({
        variant: VARIANT,
        engine,
        ...head,
        finished: false,
        roundsAsked: ROUNDS,
        failed: [],
        metrics: [],
      });
  }
}
