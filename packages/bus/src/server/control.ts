import {
  isRequestVia,
  isSystemTopic,
  MAX_READ,
  REQUEST_VIA,
  type BusToHost,
  type CallResult,
  type HostToBus,
} from '@isoloop/protocol';
import type { Broker } from '../broker/broker';
import type { BusPort } from '../broker/connection';
import { publishId } from '../broker/publishing';
import type { LogStorage } from '../engine/types';
import { recordPreview } from './preview';
import { openTap } from './tap';

/** What a control message acts on, once the bus has booted. */
export type ControlTarget = {
  b: Broker;
  /** The storage the broker's engine writes to. */
  storage: LogStorage;
  /** The port an `attach` brought, with what it held until now. */
  claim: (isolateId: string, port: MessagePort) => BusPort;
  post: (msg: BusToHost) => void;
  now: () => number;
};

/** Handles a message from the host's control port. */
export function control(msg: HostToBus, { b, storage, claim, post, now }: ControlTarget): void {
  switch (msg.t) {
    case 'boot':
      return;
    case 'attach':
      b.attach(msg.p.isolateId, msg.p.grants, claim(msg.p.isolateId, msg.p.port), {
        reattach: msg.p.reattach ?? false,
        ...(msg.p.pool === undefined ? {} : { pool: msg.p.pool }),
        ...(msg.p.token === undefined ? {} : { token: msg.p.token }),
        ...(msg.p.hub ? { hub: true } : {}),
      });
      return;
    case 'detach':
      b.detach(msg.p.isolateId, msg.p.keepOffsets, {
        wake: msg.p.wake ?? false,
        suspended: msg.p.suspended ?? false,
      });
      return;
    case 'publish': {
      const { id } = msg;
      // Only the main thread holds the control port. `kernel.publish` refuses
      // isoloop.* there, so a system-topic publish here is the kernel's own.
      const from = isSystemTopic(msg.p.topic)
        ? ({ kind: 'kernel' } as const)
        : ({ kind: 'host' } as const);
      void b.publish(from, msg.p.topic, msg.p.key, msg.p.value, publishId(msg.p)).then((r) => {
        if (id !== undefined) post({ v: 1, t: 'result', re: id, p: r });
      });
      return;
    }
    case 'request': {
      const { id } = msg;
      if (id === undefined) return; // nowhere to send the answer
      const answer = (p: CallResult): void => post({ v: 1, t: 'result', re: id, p });
      const key: unknown = msg.p.key;
      const via: unknown = msg.p.via;
      const timeoutMs: unknown = msg.p.timeoutMs;
      if (key !== undefined && typeof key !== 'string')
        return answer({ ok: false, error: { code: 'invalid', message: 'key must be a string' } });
      if (via !== undefined && !isRequestVia(via))
        return answer({
          ok: false,
          error: { code: 'invalid', message: `via must be one of ${REQUEST_VIA.join(', ')}` },
        });
      b.request(
        msg.p.topic,
        key,
        msg.p.value,
        {
          id,
          timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : 0,
          ...(via === undefined ? {} : { via }),
        },
        answer,
        publishId(msg.p),
      );
      return;
    }
    case 'flush': {
      const { id } = msg;
      void b.flush().then(
        () => id !== undefined && post({ v: 1, t: 'result', re: id, p: { ok: true, value: null } }),
        (e: unknown) =>
          id !== undefined &&
          post({
            v: 1,
            t: 'result',
            re: id,
            p: {
              ok: false,
              error: { code: 'bus_unavailable', message: `flush: write failed: ${String(e)}` },
            },
          }),
      );
      return;
    }
    case 'drop': {
      const { id } = msg;
      const answer = (p: CallResult): void => {
        if (id !== undefined) post({ v: 1, t: 'result', re: id, p });
      };
      const refusal = b.dropRefusal(msg.p.topic, msg.p.force);
      if (refusal) return answer(refusal);
      void storage.deleteTopic(msg.p.topic).then(
        (deleted) =>
          answer(
            deleted
              ? { ok: true, value: null }
              : {
                  ok: false,
                  error: { code: 'unknown_topic', message: `no stored topic ${msg.p.topic}` },
                },
          ),
        (e: unknown) =>
          answer({
            ok: false,
            error: { code: 'bus_unavailable', message: `drop ${msg.p.topic}: ${String(e)}` },
          }),
      );
      return;
    }
    case 'tap':
      openTap(b, {
        topics: Array.isArray(msg.p.topics)
          ? msg.p.topics.filter((x) => typeof x === 'string')
          : [],
        ...(msg.p.maxPerSec === undefined ? {} : { maxPerSec: msg.p.maxPerSec }),
        port: msg.p.port,
        now,
      });
      return;
    case 'read': {
      const { id } = msg;
      if (id === undefined) return;
      const answer = (p: CallResult): void => post({ v: 1, t: 'result', re: id, p });
      const topic = msg.p.topic;
      const last: unknown = msg.p.last;
      if (typeof last !== 'number' || !Number.isInteger(last) || last < 1)
        return answer({
          ok: false,
          error: { code: 'invalid', message: 'last must be a positive whole number' },
        });
      // The answer comes last, so a throw on the way to it is answered too.
      void b
        .read(topic, Math.min(last, MAX_READ))
        .then((r): CallResult =>
          r.ok
            ? { ok: true, value: r.records.map((rec) => recordPreview(topic, rec)) }
            : { ok: false, error: r.error },
        )
        .catch((e: unknown): CallResult => ({
          ok: false,
          error: { code: 'bus_unavailable', message: `read ${topic}: ${String(e)}` },
        }))
        .then(answer);
      return;
    }
    default: {
      const never: never = msg;
      return never;
    }
  }
}
