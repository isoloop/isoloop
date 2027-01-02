/*
 * The page's listeners (`kernel.on`) and how an event reaches them. Each event
 * goes to the inspection feed first, and a listener that throws stops neither
 * the others nor the kernel.
 */
import type { Kernel, KernelEvent, KernelEvents } from './kernel-types';

export type Events = {
  /**
   * An event on its way to its listeners. Each call goes on where the last one
   * stands, so when a listener causes more events, those that haven't heard
   * this one yet can be told first.
   */
  delivery: <E extends KernelEvent>(event: E, data: KernelEvents[E]) => () => void;
  /** Tells every listener, now. */
  emit: <E extends KernelEvent>(event: E, data: KernelEvents[E]) => void;
  /** Somebody listens to it. */
  heard: (event: KernelEvent) => boolean;
  on: Kernel['on'];
};

export function createEvents(
  /** Tells the inspection feed. */
  note: <E extends KernelEvent>(event: E, data: KernelEvents[E]) => void,
): Events {
  const listeners: { [E in KernelEvent]: Set<(e: KernelEvents[E]) => void> } = {
    'isolate:state': new Set(),
    'isolate:ready': new Set(),
    'isolate:crash': new Set(),
    'isolate:failed': new Set(),
    'isolate:error': new Set(),
    'isolate:beat': new Set(),
    'workers:budget': new Set(),
    'agents:unmatched': new Set(),
    'bus:ready': new Set(),
    'bus:crash': new Set(),
    'bus:recovered': new Set(),
    'bus:durability_degraded': new Set(),
    'bus:quota': new Set(),
    'bus:seed_rejected': new Set(),
    'bus:seeded': new Set(),
    'bus:orphaned_topics': new Set(),
    'bus:restart': new Set(),
    'bus:failed': new Set(),
    'bus:metrics': new Set(),
    'route:state_dropped': new Set(),
    'route:navigate_error': new Set(),
  };

  const delivery = <E extends KernelEvent>(event: E, data: KernelEvents[E]): (() => void) => {
    const rest = listeners[event].values();
    let noted = false;
    return () => {
      if (!noted) {
        noted = true;
        note(event, data);
      }
      for (const fn of rest) {
        try {
          fn(data);
        } catch (err) {
          // A listener's bug mustn't stop the other listeners or the kernel.
          console.error(`[isoloop] kernel.on('${event}') listener threw`, err);
        }
      }
    };
  };
  const emit = <E extends KernelEvent>(event: E, data: KernelEvents[E]): void => {
    delivery(event, data)();
  };

  return {
    delivery,
    emit,
    heard: (event) => listeners[event].size > 0,
    on(event, fn) {
      const set = listeners[event];
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },
  };
}
