/* Pool hubs (ADR 0023, point 35): one bus connection per pool worker, which its members' watches share. */
import type { Grants } from '@isoloop/protocol';
import {
  deadPort,
  HOST_CONNECTION_PREFIX,
  type BusController,
  type BusLink,
} from './controller-types';

/** A pool hub's connection id; one per pool worker, so a pool started again gets a new one. */
const hubConnectionId = (pool: string, n: number): string =>
  `${HOST_CONNECTION_PREFIX}hub:${pool}:${n}`;

/** A hub's grants are ignored: each member's are checked at its `join` (ADR 0023, point 37). */
const NO_GRANTS: Grants = { publish: [], subscribe: [] };

export type Hubs = {
  has(id: string): boolean;
  add: BusController['connectHub'];
  /** Moves one hub to the current bus. */
  rebind(id: string): void;
  /** The bus is down for good. */
  fail(): void;
};

/**
 * `attach` sends a hub's `attach` and returns its worker's end; `detach`
 * ends an isolate's or a hub's connection, its offsets kept. The host's own
 * connections end with `BusLink.end` instead, which drops theirs.
 */
export function createHubs(
  link: BusLink,
  attach: (
    id: string,
    grants: Grants,
    o: { reattach: boolean; pool: string; hub: true },
  ) => MessagePort,
  detach: (id: string) => void,
): Hubs {
  /** Pool hubs by connection id, each with where its worker's end goes. */
  const hubs = new Map<
    string,
    { pool: string; deliver: (port: MessagePort, reattach: boolean) => void }
  >();
  let hubSerial = 0;

  /** (Re)connects one pool hub and hands its worker the new end. */
  const bindHub = (id: string, reattach: boolean): void => {
    const h = hubs.get(id);
    if (!h) return;
    const port = link.down()
      ? deadPort()
      : attach(id, NO_GRANTS, { reattach, pool: h.pool, hub: true });
    h.deliver(port, reattach);
  };

  return {
    has: (id) => hubs.has(id),

    add(pool, deliver) {
      const id = hubConnectionId(pool, ++hubSerial);
      hubs.set(id, { pool, deliver });
      bindHub(id, false);
      return () => {
        // A hub's detach is plain: its members' detaches carry their sleep (point 42).
        if (hubs.delete(id)) detach(id);
      };
    },

    rebind(id) {
      bindHub(id, true);
    },

    fail() {
      // A hub's worker gets a port that rejects everything too.
      for (const h of hubs.values()) h.deliver(deadPort(), true);
    },
  };
}
