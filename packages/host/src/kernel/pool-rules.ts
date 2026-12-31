/* Pure: listed in packages/host/tsconfig.pure.json.
 * What the members of a pool do together (M2c, ADR 0001), as functions over
 * plain data: they share one worker, so they crash with it, and they sleep and
 * wake as a whole. `feed.ts` and `sleep.ts` do what they say.
 */
import { memberIdle, suspendAfter, type HiddenSince, type Sleeper } from './idle';
import type { CrashReason, SupervisorEffect, SupervisorInput } from '../supervisor/machine';

type Crash = { reason: CrashReason; message: string };

/**
 * How a member connects to the bus: by its pool, and the token of this
 * instance, new at each start and kept across a bus restart (ADR 0023, point
 * 36). Nothing for an isolate with a worker of its own.
 */
export const membership = ({
  manifest,
  token,
}: {
  readonly manifest: Sleeper['manifest'];
  readonly token: string | undefined;
}): { pool: string; token: string } | Record<string, never> =>
  manifest.pool === undefined || token === undefined ? {} : { pool: manifest.pool, token };

/**
 * The crash among a member's effects that the others share, if any: one whose
 * reason is the worker's (it stopped beating, or the worker itself errored). A
 * member's own fatal error, ready timeout or version mismatch stays its own.
 */
export function sharedCrash(effects: readonly SupervisorEffect[]): Crash | undefined {
  for (const fx of effects)
    if (fx.k === 'emit' && fx.event === 'isolate:crash') {
      const { reason } = fx.data;
      return reason === 'unresponsive' || reason === 'worker_error' ? fx.data : undefined;
    }
  return undefined;
}

/**
 * What the others are told of it. The worker's failure already says so, and
 * names no member: the kernel can't know which caused it. Only a kill names
 * the one it was aimed at.
 */
export const sharedMessage = (
  { manifest }: { readonly manifest: { readonly id: string } },
  pool: string | undefined,
  input: SupervisorInput,
  message: string,
): string =>
  input.k === 'workerError' && input.pool === undefined
    ? `pool "${pool}" restarted: "${manifest.id}" took the worker down (${message})`
    : message;

/** Whether `m` crashes with `who`, whose `worker` failed: any other isolate on it. */
export const crashesWith = <M extends { readonly loaded: { readonly worker: unknown } | null }>(
  m: M,
  who: M,
  worker: unknown,
): boolean => m !== who && m.loaded?.worker === worker;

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
  // One by one, up to the first that isn't idle: this runs for each idle member, every 50 ms.
  for (const other of all) {
    if (other === m || other.manifest.pool !== pool) continue;
    const st = other.sup.state;
    if (st === 'stopped' || st === 'failed' || st === 'suspended') continue;
    if (!memberIdle(other, at, hiddenSince)) return false;
  }
  return true;
}

/** Who wakes when `who` does: any member's wake condition wakes the whole pool. */
export function wakeTogether<M extends Sleeper>(who: M, all: Iterable<M>): M[] {
  const { pool } = who.manifest;
  if (pool === undefined) return [who];
  const members: M[] = [];
  for (const m of all)
    if (m.manifest.pool === pool && (m === who || m.sup.state === 'suspended')) members.push(m);
  return members;
}

/**
 * The members of a pool that ask to sleep in vain, since the others never do;
 * `undefined` when there are none of either.
 */
export function sleepless<M extends Sleeper>(
  pool: string,
  all: Iterable<M>,
): { asks: M[]; never: M[] } | undefined {
  // A loop, not a copy of all to filter: this runs for each member that is spawned.
  const members: M[] = [];
  for (const m of all) if (m.manifest.pool === pool) members.push(m);
  const asks = members.filter((m) => suspendAfter(m.manifest) !== undefined);
  const never = members.filter((m) => suspendAfter(m.manifest) === undefined);
  return asks.length > 0 && never.length > 0 ? { asks, never } : undefined;
}
