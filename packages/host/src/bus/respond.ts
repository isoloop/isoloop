/*
 * The commit point of a `kernel.respond` connection. Its handlers run at
 * once and settle in any order, but a commit is a prefix: it covers every
 * record up to its offset. So the connection commits every request before
 * the oldest one still running, and never that one.
 */
import type { CommitPoint } from '@isoloop/protocol';

/** Records delivered to one respond port, in the order they arrived. */
export type Running = {
  /** A record arrived; `point` is what settling it commits. Returns its token. */
  add(point: CommitPoint): number;
  /**
   * The record `token` settled. Returns the commit point once the oldest
   * records are all settled, with how many it covers, or `undefined` while
   * an older one still runs.
   */
  settle(token: number): { point: CommitPoint; records: number } | undefined;
  /** Records delivered and not yet covered by a commit point. */
  readonly size: number;
};

export function createRunning(): Running {
  const order: { token: number; point: CommitPoint; done: boolean }[] = [];
  const byToken = new Map<number, (typeof order)[number]>();
  let next = 0;
  return {
    add(point) {
      const entry = { token: next++, point, done: false };
      order.push(entry);
      byToken.set(entry.token, entry);
      return entry.token;
    },
    settle(token) {
      const entry = byToken.get(token);
      if (!entry || entry.done) return undefined;
      entry.done = true;
      let point: CommitPoint | undefined;
      let records = 0;
      while (order[0]?.done) {
        const e = order.shift();
        if (!e) break;
        byToken.delete(e.token);
        point = e.point;
        records++;
      }
      return point ? { point, records } : undefined;
    },
    get size() {
      return order.length;
    },
  };
}
