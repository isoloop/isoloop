// The gate run's JSON (M13 Benchmark gate, docs/plans/m13-benchmark-gate.md),
// written by run.ts. Budgets and the baseline comparison read this shape, so a
// change to it bumps `schema`.

/** Which way is better for a metric. */
export type Better = 'higher' | 'lower';

/** A figure from one bench, on one engine, measured once per round. */
export type Metric = {
  /** Stable id, e.g. `throughput.memory.deliveredPerSec`. Unique with `engine`. */
  id: string;
  /** The bench it comes from: `throughput`, `click-to-paint`, `memory`, `pools`. */
  bench: string;
  /** `chromium`, `firefox` or `webkit`. */
  engine: string;
  /** e.g. `records/s`, `ms`, `MB`. */
  unit: string;
  better: Better;
  /** One value per round that produced it, in round order. */
  values: number[];
  median: number;
  /** Between rounds: max − min, and that range over the median. */
  spread: { min: number; max: number; range: number; relative: number };
  /**
   * The same figure for the native counterpart, where the bench has one
   * (the main-thread counter in click-to-paint, own workers in pools). Shown
   * as a ratio, never asserted.
   */
  native?: { label: string; values: number[]; median: number };
  /** Facts that change how the figure reads, e.g. `storage: memory (open_failed)`. */
  notes?: string[];
};

/** A bench run that failed in a round; its metrics miss that round. */
export type RunFailure = { bench: string; round: number; exitCode: number | null };

export type GateResult = {
  schema: 1;
  /** ISO time the run finished. */
  finishedAt: string;
  /** The commit measured (the PR's head). */
  headSha: string;
  /** The last commit that touched bench/, so a baseline can tell bench code changes. */
  benchCommit: string;
  playwright: string;
  node: string;
  /** `base` (4 pinned cores at 2.0 GHz, decision 10), or `dev` off the bench machine. */
  deviceClass: string;
  /** `bench-machine-1`, or `dev`. Figures from two machines are never compared. */
  machine: string;
  rounds: number;
  metrics: Metric[];
  /** Report-only output, kept as the bench prints it (codec). */
  reports: Record<string, string>;
  failures: RunFailure[];
};
