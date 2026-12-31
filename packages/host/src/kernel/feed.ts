/*
 * Runs the supervisor for an isolate and does what it says (design §4.3), each
 * effect at once and in order, since a page's listener can call the kernel in
 * the middle of it. Only this module writes a slot's `sup` and `timer`.
 */
import type { Compositor } from '../render/compositor';
import {
  step,
  type IsolateSupervision,
  type SupervisorConfig,
  type SupervisorEffect,
  type SupervisorInput,
} from '../supervisor/machine';
import type { HostLag } from '../supervisor/timers';
import type { IsolateManifest, KernelEvent, KernelEvents } from './kernel-types';
import { mayRestart } from './lifecycle';
import type { LoadedWorker } from './loader';
import type { Workers } from './workers';

/** An isolate as this module sees it. The kernel owns it. */
export type FedSlot = {
  readonly manifest: IsolateManifest;
  readonly loaded: LoadedWorker | null;
  sup: IsolateSupervision;
  /** The restart that waits out its backoff. */
  timer: ReturnType<typeof setTimeout> | undefined;
};

export function createFeed<S extends FedSlot>(o: {
  slots: ReadonlyMap<string, S>;
  cfg: SupervisorConfig;
  hostLag: Pick<HostLag, 'total'>;
  compositor: Pick<Compositor, 'busy' | 'fallback' | 'freeze'>;
  workers: Pick<Workers<S>, 'start' | 'shutdown' | 'terminate'>;
  /** Puts it in the wake queue. */
  wake: (slot: S) => void;
  emit: <E extends KernelEvent>(event: E, data: KernelEvents[E]) => void;
}): (slot: S, input: SupervisorInput) => void {
  const { slots, cfg, hostLag, compositor, wake, emit } = o;
  const { start, shutdown, terminate } = o.workers;

  const run = (slot: S, effects: SupervisorEffect[]): void => {
    const id = slot.manifest.id;
    for (const fx of effects) {
      switch (fx.k) {
        case 'terminate':
          terminate(slot);
          break;
        case 'shutdown':
          shutdown(slot, fx.graceMs);
          break;
        case 'suspend':
          compositor.freeze(id);
          shutdown(slot, fx.graceMs, 'suspend');
          break;
        case 'wake':
          wake(slot);
          break;
        case 'spawn':
          clearTimeout(slot.timer);
          slot.timer = setTimeout(() => {
            slot.timer = undefined;
            if (mayRestart(slot.sup.state)) start(slot);
          }, fx.afterMs);
          break;
        case 'showBusy':
        case 'hideBusy':
          compositor.busy(id, fx.k === 'showBusy');
          break;
        case 'showFallback':
          compositor.fallback(
            id,
            {
              id,
              reason: fx.reason,
              message: fx.message,
              respawn: () => {
                if (slots.get(id) === slot) feed(slot, { k: 'respawn' });
              },
            },
            slot.manifest.fallback,
          );
          break;
        case 'hideFallback':
          compositor.fallback(id, null);
          break;
        case 'emit':
          switch (fx.event) {
            case 'isolate:state':
              emit(fx.event, { id, ...fx.data });
              break;
            case 'isolate:ready':
              emit(fx.event, { id });
              break;
            case 'isolate:crash':
            case 'isolate:failed':
              emit(fx.event, {
                id,
                ...fx.data,
                ...(slot.manifest.pool === undefined ? {} : { pool: slot.manifest.pool }),
              });
              break;
            case 'isolate:error':
              emit(fx.event, { id, ...fx.data });
              break;
          }
          break;
      }
    }
  };

  const feed = (slot: S, input: SupervisorInput): void => {
    const loaded = slot.loaded;
    const { s, effects } = step(slot.sup, input, cfg, hostLag.total());
    slot.sup = s;
    run(slot, effects);
    // A member that crashed with its pool doesn't pass the crash on: poolFate
    // is already going through the others, with the message they all share.
    if (loaded?.pool !== undefined && input.k !== 'poolCrash')
      poolFate(slot, loaded, input, effects);
  };

  /**
   * A pool's members share fate (M2c, ADR 0001). When one crashes for a
   * reason that is the worker's (it stopped beating, or the worker itself
   * errored), every other member on that worker crashes with it, so the
   * worker is terminated with its last member and they all restart in a new
   * one, each replaying from its committed offsets. A member's own fatal
   * error, ready timeout or version mismatch stays that member's: it leaves
   * the pool alone.
   */
  const poolFate = (
    slot: S,
    loaded: LoadedWorker,
    input: SupervisorInput,
    effects: SupervisorEffect[],
  ): void => {
    for (const fx of effects) {
      if (fx.k !== 'emit' || fx.event !== 'isolate:crash') continue;
      const { reason, message } = fx.data;
      if (reason !== 'unresponsive' && reason !== 'worker_error') return;
      const at = performance.now();
      // The worker's failure already says so, and names no member: the kernel
      // can't know which caused it. Only a kill names the one it was aimed at.
      const killed = input.k === 'workerError' && input.pool === undefined;
      const why = killed
        ? `pool "${loaded.pool}" restarted: "${slot.manifest.id}" took the worker down (${message})`
        : message;
      for (const other of slots.values())
        if (other !== slot && other.loaded?.worker === loaded.worker) {
          feed(other, { k: 'poolCrash', at, reason, message: why });
          // One still shutting down for suspension didn't crash, but its worker is gone.
          terminate(other);
        }
      return;
    }
  };

  return feed;
}
