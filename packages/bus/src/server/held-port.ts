/** An isolate's port while the contracts load: it holds what the isolate sends, up to a limit. */
import type { BusToIsolate, CallResult } from '@isoloop/protocol';
import type { BusPort } from '../broker/connection';

/** A `MessagePort` as a broker `BusPort`, holding messages until the broker listens. */
export type HeldPort = BusPort & { held: unknown[] };

export function holdPort(
  port: MessagePort,
  limit: number,
  reject: (port: MessagePort, re: string) => void,
): HeldPort {
  let handler: ((msg: unknown) => void) | undefined;
  let buffered = 0;
  const held: HeldPort = {
    held: [],
    post(msg: BusToIsolate) {
      port.postMessage(msg);
    },
    onMessage(h) {
      handler = h;
      for (const msg of held.held.splice(0)) h(msg);
    },
    close() {
      // What a closed port buffered is dropped: its isolate was stopped before the broker took it.
      held.held.length = 0;
      port.close();
    },
  };
  port.addEventListener('message', (e: MessageEvent<unknown>) => {
    if (handler) {
      handler(e.data);
      return;
    }
    const msg = e.data;
    if (isPublishes(msg)) {
      // Each record counts against the limit, as if sent alone: the records
      // that fit are held, the rest are answered `bus_unavailable` now.
      const room = Math.max(0, limit - buffered);
      const kept = msg.p.records.slice(0, room);
      for (const r of msg.p.records.slice(room)) {
        const id: unknown = typeof r === 'object' && r !== null ? Reflect.get(r, 'id') : undefined;
        if (typeof id === 'string') reject(port, id);
      }
      if (kept.length === 0) return;
      buffered += kept.length;
      held.held.push({ ...msg, p: { ...msg.p, records: kept } });
      return;
    }
    if (isPublishLike(msg)) {
      if (buffered >= limit) {
        if (typeof msg.id === 'string') reject(port, msg.id);
        return;
      }
      buffered++;
    }
    held.held.push(msg);
  });
  port.start();
  return held;
}

const isPublishes = (m: unknown): m is { t: 'publishes'; p: { records: unknown[] } } =>
  typeof m === 'object' &&
  m !== null &&
  't' in m &&
  m.t === 'publishes' &&
  'p' in m &&
  typeof m.p === 'object' &&
  m.p !== null &&
  'records' in m.p &&
  Array.isArray(m.p.records);

const isPublishLike = (m: unknown): m is { t: string; id?: unknown } =>
  typeof m === 'object' && m !== null && 't' in m && (m.t === 'publish' || m.t === 'request');

export const unavailable = (what: string): CallResult => ({
  ok: false,
  error: {
    code: 'bus_unavailable',
    message: `${what}: the bus buffer is full while contracts load`,
  },
});
