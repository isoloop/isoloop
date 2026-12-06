// Keeps the raw files a bench leaves in bench-results/, because the runner
// clears that folder before every bench. They go next to the gate result:
// <dir of --out>/archive/r<round>/<bench>/. Nothing here is read back by the
// gate; it exists so reported-only cases (the throughput matrix) survive a run.
import { cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function archiveDir(out: string, round: number, bench: string): string {
  return join(dirname(out), 'archive', `r${round}`, bench);
}

/** Copies `results` to its archive folder; returns that folder, or null if there was nothing to copy. */
export function archiveResults(
  results: string,
  out: string,
  round: number,
  bench: string,
): string | null {
  if (!existsSync(results)) return null;
  const to = archiveDir(out, round, bench);
  cpSync(results, to, { recursive: true });
  return to;
}
