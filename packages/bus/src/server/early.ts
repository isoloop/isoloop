/** Before the broker exists: the control messages that wait, and the ports isolates attached with. */
import type { BusToHost, BusToIsolate, HostToBus } from '@isoloop/protocol';
import { holdPort, unavailable, type HeldPort } from './held-port';

/** What waits for the broker. */
export type Early = {
  wait: (msg: HostToBus) => void;
  /** Hands an `attach`'s port to the broker: the one held for it, or a new one. */
  claim: (isolateId: string, port: MessagePort) => HeldPort;
  /** The control messages that waited, in order, taken out of here. */
  take: () => HostToBus[];
  /** Drops everything: the bus failed before it could boot. */
  close: () => void;
};

/** `limit` counts the publishes held per port, and those held from the host. */
export function createEarly(limit: number, post: (msg: BusToHost) => void): Early {
  /** Control messages that arrived before the broker, replayed in order. */
  const early: HostToBus[] = [];
  /**
   * Ports attached before the broker, by the port each `attach` brought: they
   * buffer what their isolate sends. Keyed by port, not id, so a replayed
   * `attach` takes its own port even when the id was detached and attached
   * again before boot (#648).
   */
  const heldPorts = new Map<MessagePort, HeldPort>();
  /** Each id's latest port attached before the broker, closed by a `detach` or a later `attach`. */
  const ports = new Map<string, HeldPort>();
  let earlyPublishes = 0;

  const held = (port: MessagePort): HeldPort =>
    holdPort(port, limit, (p, re) => {
      p.postMessage({ v: 1, t: 'result', re, p: unavailable('publish') } satisfies BusToIsolate);
    });

  /** Before the broker: keep what can wait, hold ports, reject publishes past the limit. */
  const wait = (msg: HostToBus): void => {
    switch (msg.t) {
      case 'attach': {
        ports.get(msg.p.isolateId)?.close();
        const port = held(msg.p.port);
        heldPorts.set(msg.p.port, port);
        ports.set(msg.p.isolateId, port);
        break;
      }
      case 'detach':
        ports.get(msg.p.isolateId)?.close();
        ports.delete(msg.p.isolateId);
        break;
      case 'publish':
      case 'request':
        if (earlyPublishes >= limit) {
          if (msg.id !== undefined)
            post({ v: 1, t: 'result', re: msg.id, p: unavailable(`kernel.${msg.t}`) });
          return;
        }
        earlyPublishes++;
        break;
      case 'drop':
      case 'tap':
      case 'read':
        early.push(msg);
        return;
      case 'flush':
        // Nothing is written before the broker exists.
        if (msg.id !== undefined)
          post({ v: 1, t: 'result', re: msg.id, p: { ok: true, value: null } });
        return;
      case 'boot':
        return;
    }
    early.push(msg);
  };

  return {
    wait,
    claim(isolateId, brought) {
      const port = heldPorts.get(brought) ?? held(brought);
      heldPorts.delete(brought);
      if (ports.get(isolateId) === port) ports.delete(isolateId);
      return port;
    },
    take: () => early.splice(0),
    close() {
      for (const p of heldPorts.values()) p.close();
      heldPorts.clear();
      ports.clear();
      early.length = 0;
    },
  };
}
