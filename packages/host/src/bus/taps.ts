/* The inspection feed's taps (ADR 0020, decision 3), each on its own port to the bus worker. */
import { isBusToTap, type BusToTap } from '@isoloop/protocol';
import type { BusLink, TapSpec } from './controller-types';

export type Taps = {
  add(id: number, spec: TapSpec, fn: (m: BusToTap) => void): () => void;
  /** Opens every tap of an older bus again on bus `gen`. */
  rebind(gen: number): void;
  destroy(): void;
};

export function createTaps(link: BusLink): Taps {
  /** Open taps, each on its own port to the bus worker of generation `gen`. */
  const taps = new Map<
    number,
    { spec: TapSpec; fn: (m: BusToTap) => void; port: MessagePort | null; gen: number }
  >();

  /** (Re)opens one tap on the current (or next) bus worker. */
  const bindTap = (id: number): void => {
    const t = taps.get(id);
    if (!t) return;
    t.port?.close();
    const { port1, port2 } = new MessageChannel();
    t.port = port1;
    t.gen = link.gen();
    port1.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (taps.get(id)?.port !== port1 || !isBusToTap(e.data)) return;
      try {
        t.fn(e.data);
      } catch (err) {
        console.error('[isoloop] tap handler threw', err);
      }
    });
    port1.start();
    const p = {
      topics: [...t.spec.topics],
      port: port2,
      ...(t.spec.maxPerSec === undefined ? {} : { maxPerSec: t.spec.maxPerSec }),
    };
    link.send({ v: 1, t: 'tap', p }, [port2]);
  };

  return {
    add(id, spec, fn) {
      taps.set(id, { spec, fn, port: null, gen: link.gen() });
      if (!link.down()) bindTap(id);
      return () => {
        const t = taps.get(id);
        if (!t) return;
        taps.delete(id);
        t.port?.postMessage({ v: 1, t: 'close', p: {} });
        t.port?.close();
      };
    },

    rebind(gen) {
      for (const [id, t] of taps) if (t.gen < gen) bindTap(id);
    },

    destroy() {
      for (const t of taps.values()) t.port?.close();
      taps.clear();
    },
  };
}
