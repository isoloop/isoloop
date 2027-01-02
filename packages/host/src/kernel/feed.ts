/*
 * Runs the supervisor for an isolate and does what it says (design §4.3) at
 * once: the work of a step first, then its events, since a page's listener can
 * call the kernel in the middle of them. Only this module writes a slot's
 * `sup` and `timer`.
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
import { crashesWith, sharedCrash, sharedMessage } from './pool-rules';
import type { Workers } from './workers';

type EventEffect = Extract<SupervisorEffect, { k: 'emit' }>;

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
  /** An event for the page; each call tells the listeners that haven't heard it yet. */
  delivery: <E extends KernelEvent>(event: E, data: KernelEvents[E]) => () => void;
}): (slot: S, input: SupervisorInput) => void {
  const { slots, cfg, hostLag, compositor, wake, delivery } = o;
  const { start, shutdown, terminate } = o.workers;

  /**
   * Events not yet heard by every listener, by isolate id; the first may be on
   * its way. A listener that causes more for the same id, or for the next
   * isolate with it, first lets the others hear the ones before them. So every
   * listener gets them in the order the states changed, and still before the
   * call that caused them returns.
   */
  const due = new Map<string, { slot: S; fx: EventEffect; tell?: () => void }[]>();

  const handOver = (id: string): void => {
    const events = due.get(id);
    for (let e = events?.[0]; e; e = events?.[0]) {
      e.tell ??= deliveryOf(id, e.slot, e.fx);
      e.tell();
      // Unless a listener's own call got here first, and told them the rest too.
      if (events?.[0] === e) events.shift();
    }
    due.delete(id);
  };

  const run = (slot: S, effects: SupervisorEffect[]): void => {
    if (effects.length === 0) return;
    const id = slot.manifest.id;
    // Listed before the work: a fallback can respawn the isolate as it's shown.
    const events = effects.filter((fx) => fx.k === 'emit').map((fx) => ({ slot, fx }));
    const said = events.length > 0;
    const before = due.get(id);
    if (before) before.push(...events);
    else if (said) due.set(id, events);
    try {
      for (const fx of effects) if (fx.k !== 'emit') work(slot, id, fx);
    } finally {
      if (said) handOver(id);
    }
  };

  const work = (slot: S, id: string, fx: Exclude<SupervisorEffect, EventEffect>): void => {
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
    }
  };

  const deliveryOf = (id: string, slot: S, fx: EventEffect): (() => void) => {
    if (fx.event === 'isolate:ready') return delivery(fx.event, { id });
    if (fx.event === 'isolate:state' || fx.event === 'isolate:error')
      return delivery(fx.event, { id, ...fx.data });
    let pool: string | undefined;
    try {
      ({ pool } = slot.manifest);
    } catch {
      // A getter that throws: the event goes out without the pool's name.
    }
    return delivery(fx.event, { id, ...fx.data, ...(pool === undefined ? {} : { pool }) });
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
    const crash = sharedCrash(effects);
    if (!crash) return;
    const at = performance.now();
    const message = sharedMessage(slot, loaded.pool, input, crash.message);
    for (const other of slots.values())
      if (crashesWith(other, slot, loaded.worker)) {
        feed(other, { k: 'poolCrash', at, reason: crash.reason, message });
        // One still shutting down for suspension didn't crash, but its worker is gone.
        terminate(other);
      }
  };

  return feed;
}
