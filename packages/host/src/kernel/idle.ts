/* Pure: listed in packages/host/tsconfig.pure.json.
 * Whether an isolate may sleep now (ADR 0001): idleness and visibility, as
 * functions over plain data. `kernel/sleep.ts` keeps what they read.
 */
import type { IdleReport } from '@isoloop/protocol';
import type { IsolateState } from '../supervisor/machine';

/** What the idle check reads of an isolate. */
export type Sleeper = {
  readonly manifest: {
    readonly suspend?: 'never' | 'when-idle' | { whenIdle: { afterMs: number } } | undefined;
    readonly surface?: unknown;
    readonly pool?: string | undefined;
  };
  readonly sup: { readonly state: IsolateState };
  /** From the last beat; `undefined` before the first. */
  readonly idle: IdleReport | undefined;
};

/**
 * When an isolate's surface last stopped being visible, on the clock of `at`;
 * `undefined` while it's visible. Asked only for isolates with a surface.
 */
export type HiddenSince<M> = (m: M) => number | undefined;

/** `afterMs` for a suspendable manifest, or `undefined` for `'never'`. */
export function suspendAfter({ suspend: s }: Sleeper['manifest']): number | undefined {
  if (s === undefined || s === 'never') return undefined;
  if (s === 'when-idle') return 60_000;
  return s.whenIdle.afterMs;
}

function memberIdle<M extends Sleeper>(m: M, at: number, hiddenSince: HiddenSince<M>): boolean {
  const afterMs = suspendAfter(m.manifest);
  const idle = m.idle;
  if (afterMs === undefined || m.sup.state !== 'running' || !idle) return false;
  if (idle.holds.length > 0 || idle.inFlight > 0 || idle.sinceDeliveryMs < afterMs) return false;
  if (!m.manifest.surface) return true;
  const since = hiddenSince(m);
  return since !== undefined && at - since >= afterMs;
}

/**
 * Suspendable now (ADR 0001). A pool member only when its whole pool is:
 * every other member not stopped or failed is idle or already suspended,
 * so the pool suspends as a whole (M2c).
 */
export function isIdle<M extends Sleeper>(
  m: M,
  all: Iterable<M>,
  at: number,
  hiddenSince: HiddenSince<M>,
): boolean {
  if (!memberIdle(m, at, hiddenSince)) return false;
  const pool = m.manifest.pool;
  if (pool === undefined) return true;
  for (const other of all) {
    if (other === m || other.manifest.pool !== pool) continue;
    const st = other.sup.state;
    if (st === 'stopped' || st === 'failed' || st === 'suspended') continue;
    if (!memberIdle(other, at, hiddenSince)) return false;
  }
  return true;
}
