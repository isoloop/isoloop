/*
 * Suspension in the kernel (ADR 0001): puts isolates to sleep and wakes them,
 * as the idle check (`idle.ts`) and the wake queue (`wake-queue.ts`) decide.
 * It owns what only they read: whether a surface is in view, and the queue.
 */
import type { Retention } from '@isoloop/protocol';
import type { SupervisorInput } from '../supervisor/machine';
import { isIdle, suspendAfter, type Sleeper } from './idle';
import { wakeOrder, wakeStep, type WakeEffect, type WakeInput, type Wakes } from './wake-queue';

/** An isolate as this module sees it. The kernel owns it. */
export type SleepSlot = Sleeper & { readonly manifest: { readonly id: string } };

export type Sleep<S extends SleepSlot> = {
  /** A spawned isolate, once the kernel lists it. */
  add(slot: S): void;
  /** Its surface's host, watched for coming into view when the isolate may sleep. */
  observe(slot: S, host: Element | undefined): void;
  unobserve(host: Element | undefined): void;
  /** Suspendable now. */
  idle(slot: S, at: number): boolean;
  /** Queues an isolate, and the sleeping rest of its pool, and starts what fits. */
  wake(slot: S): void;
  /** It starts, however that came: it no longer waits to wake. */
  started(slot: S): void;
  /** The page was hidden or shown. */
  visibility(slot: S, at: number): void;
  tick(): void;
  warnLossy(subs: readonly { consumer: string; topic: string }[]): void;
  destroy(): void;
};

export function createSleep<S extends SleepSlot>(o: {
  slots: ReadonlyMap<string, S>;
  maxWakes: number;
  topics: readonly { name: string; retention: Retention }[];
  /** Where an isolate's surface is on screen. */
  placeOf: (id: string) => { top: number; left: number } | undefined;
  feed: (slot: S, input: SupervisorInput) => void;
  start: (slot: S) => void;
}): Sleep<S> {
  const { slots, maxWakes, placeOf, feed, start } = o;
  const retentionOf = new Map(o.topics.map((t) => [t.name, t.retention]));
  const seen = new WeakMap<
    S,
    {
      id: string;
      /** The surface is on screen (IntersectionObserver), ignoring the tab's visibility. */
      intersecting: boolean;
      /** `performance.now()` when the surface last stopped being visible. */
      hiddenSince: number;
      warnedTopics: Set<string>;
    }
  >();
  let wakes: Wakes<S> = { queue: [], asked: new Set(), waking: [] };

  const visible = (slot: S): boolean =>
    Boolean(slot.manifest.surface) && seen.get(slot)?.intersecting === true && !document.hidden;
  const hiddenSince = (slot: S): number | undefined =>
    visible(slot) ? undefined : seen.get(slot)?.hiddenSince;

  /** Pools already warned that a member's `suspend` has no effect. */
  const warnedPools = new Set<string>();
  /**
   * Registration warning (M2c): a pool suspends only as a whole, so a member
   * that asks for `suspend` in a pool with a member that never suspends
   * never will. Warns once per pool.
   */
  function warnPoolSuspend(pool: string): void {
    if (warnedPools.has(pool)) return;
    const members = [...slots.values()].filter((s) => s.manifest.pool === pool);
    const asks = members.filter((s) => suspendAfter(s.manifest) !== undefined);
    const never = members.filter((s) => suspendAfter(s.manifest) === undefined);
    if (asks.length === 0 || never.length === 0) return;
    warnedPools.add(pool);
    console.warn(
      `[isoloop] pool "${pool}" suspends only as a whole, and ${never.map((s) => `"${s.manifest.id}"`).join(', ')} never suspends, so \`suspend\` on ${asks.map((s) => `"${s.manifest.id}"`).join(', ')} has no effect (ADR 0001).`,
    );
  }

  const stepWakes = (input: WakeInput<S>): WakeEffect<S>[] => {
    const { s, effects } = wakeStep(wakes, input);
    wakes = s;
    return effects;
  };

  const feedWakes = (input: WakeInput<S>): void => {
    const effects = stepWakes(input);
    // What an effect leads to goes to the end of the same list.
    for (const fx of effects) {
      switch (fx.k) {
        case 'order': {
          const ids = wakeOrder(
            fx.who.map((slot) => {
              const { id } = slot.manifest;
              return { id, rect: visible(slot) ? placeOf(id) : undefined };
            }),
          );
          effects.push(...stepWakes({ k: 'ordered', ids, room: fx.room }));
          break;
        }
        case 'start':
          start(fx.who);
          break;
        case 'next':
          effects.push(...stepWakes({ ...fx, here: fx.ids.map((id) => slots.get(id)) }));
          break;
      }
    }
  };

  /** Starts queued wakes, visible surfaces first in on-screen order, at most `maxWakes` at once. */
  const pump = (): void => {
    feedWakes({
      k: 'pump',
      // By the id it was added with: reading the manifest can run a getter of the page.
      state: (slot) => (slots.get(seen.get(slot)?.id ?? '') === slot ? slot.sup.state : undefined),
      max: maxWakes,
    });
  };

  const observer =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver((entries) => {
          const at = performance.now();
          for (const e of entries) {
            const id = e.target instanceof HTMLElement ? e.target.dataset['isolateId'] : undefined;
            const slot = id === undefined ? undefined : slots.get(id);
            const v = slot && seen.get(slot);
            if (!v) continue;
            const was = visible(slot);
            v.intersecting = e.isIntersecting;
            if (was && !visible(slot)) v.hiddenSince = at;
            if (visible(slot)) feed(slot, { k: 'wake' });
          }
        });

  return {
    add(slot) {
      seen.set(slot, {
        id: slot.manifest.id,
        intersecting: true,
        hiddenSince: performance.now(),
        warnedTopics: new Set(),
      });
      if (slot.manifest.pool !== undefined) warnPoolSuspend(slot.manifest.pool);
    },

    observe(slot, host) {
      if (host && suspendAfter(slot.manifest) !== undefined) observer?.observe(host);
    },

    unobserve(host) {
      if (host) observer?.unobserve(host);
    },

    idle: (slot, at) => isIdle(slot, slots.values(), at, hiddenSince),

    wake(slot) {
      const { pool } = slot.manifest;
      // Any member's wake condition wakes the whole pool (M2c, ADR 0001).
      feedWakes({
        k: 'wake',
        who:
          pool === undefined
            ? [slot]
            : [...slots.values()].filter(
                (x) => x.manifest.pool === pool && (x === slot || x.sup.state === 'suspended'),
              ),
      });
      pump();
    },

    started(slot) {
      feedWakes({ k: 'started', who: slot });
    },

    visibility(slot, at) {
      const v = seen.get(slot);
      if (document.hidden && v?.intersecting) v.hiddenSince = at;
      feed(slot, document.hidden ? { k: 'hidden' } : { k: 'visible', at });
      if (visible(slot)) feed(slot, { k: 'wake' });
    },

    tick() {
      if (wakes.queue.length > 0) pump();
    },

    /** Registration warning: a suspendable isolate reading a topic that can drop records while it sleeps. */
    warnLossy(subs) {
      for (const { consumer, topic } of subs) {
        const slot = slots.get(consumer);
        const warned = slot && seen.get(slot)?.warnedTopics;
        if (!warned || suspendAfter(slot.manifest) === undefined || warned.has(topic)) continue;
        const r = retentionOf.get(topic);
        if (r?.kind !== 'last-n' && r?.kind !== 'time') continue;
        warned.add(topic);
        console.warn(
          `[isoloop] "${consumer}" can be suspended and reads ${topic} (${r.kind} retention): records it misses while suspended may be dropped, which arrives as a gap (ADR 0001).`,
        );
      }
    },

    destroy() {
      observer?.disconnect();
    },
  };
}
