/* Pure: listed in packages/host/tsconfig.pure.json.
 * When an isolate's next worker may start, as functions over plain data. The
 * bus connection, the pool member and the surface all go by the isolate's id,
 * so two workers for one id never run at once: the next one waits until the
 * last one is gone. `workers.ts` and `feed.ts` act on the answers.
 */
import type { IsolateState } from '../supervisor/machine';

/**
 * Asked to start an isolate: `start` it, `wait` for the last worker with its
 * id, stopped or suspended, or (`undefined`) nothing. It waits once however
 * often it's asked meanwhile: a second start would skip the backoff if the
 * first one failed.
 */
export const startFate = (closing: boolean, waiting: boolean): 'start' | 'wait' | undefined =>
  closing ? (waiting ? undefined : 'wait') : 'start';

/**
 * The worker an isolate waited for is gone: `start` it, `wake` it, or nothing,
 * when it started some other way or no longer holds its id.
 */
export function afterClosed(
  waiting: boolean,
  /** Whether the kernel still lists it. Asked only while it waits. */
  listed: () => boolean,
  state: () => IsolateState,
): 'start' | 'wake' | undefined {
  if (!waiting || !listed()) return undefined;
  // Asleep: through the wake queue again, with its whole pool.
  return mayRestart(state()) ? 'start' : 'wake';
}

/** The wait before a restart is over. A stop meanwhile wins. */
export const mayRestart = (state: IsolateState): boolean => state === 'restarting';

/**
 * What the bus keeps of an isolate whose worker ends. Records wake a suspended
 * headless isolate (ADR 0001); visual or headless, its watched topics keep
 * their snapshot maps for its wake (ADR 0023, point 45).
 */
export const keptByBus = (who: {
  readonly manifest: { readonly surface?: unknown };
  readonly sup: { readonly state: IsolateState };
}): { wake: boolean; suspended: boolean } => ({
  wake: who.sup.state === 'suspended' && !who.manifest.surface,
  suspended: who.sup.state === 'suspended',
});
