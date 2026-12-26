import type { ErrorCode } from '@isoloop/protocol';
import type { LogEngine } from '../engine/types';
import type { Connection, Group, PortCounts, Topic } from './connection';
import type { PoolBook } from './pools';
import type { WatchBook, WatchStats } from './watch';

/**
 * Cumulative counters for metrics (design §6.3); the bus worker turns them into rates.
 *
 * @internal
 */
export type BrokerStats = {
  /** `head` and `retained` are the engine's, at the time of the sample (ADR 0020, decision 2). */
  topics: { topic: string; records: number; bytes: number; head: number; retained: number }[];
  /** `lag` is `head − cursor`: records not yet delivered. */
  subscriptions: {
    consumer: string;
    topic: string;
    lag: number;
    credit: number;
    /** `deliver`s sent since the broker started; a group's is its members' summed. */
    deliveries: number;
    /** Records those `deliver`s carried. */
    delivered: number;
  }[];
  /**
   * Messages by type on each isolate's port since the broker started (the
   * host's request port included). `hub` is set on a pool's hub connection:
   * the pool's name. @experimental `hub`
   */
  ports: { isolate: string; messages: PortCounts; hub?: string }[];
  /** Rejected publishes and requests, by error code. */
  rejected: Partial<Record<ErrorCode, number>>;
  /** Topics watched now or since the broker started (ADR 0023, point 25). */
  watches: WatchStats[];
};

/** What the counters are read from. */
export type StatsSource = {
  conns: ReadonlyMap<string, Connection>;
  topics: ReadonlyMap<string, Topic>;
  engine: LogEngine;
  rejected: BrokerStats['rejected'];
  pools: PoolBook;
  watches: WatchBook;
};

/** Counters for the 1 s metrics sample. */
export function brokerStats({
  conns,
  topics,
  engine,
  rejected,
  pools,
  watches,
}: StatsSource): BrokerStats {
  const subscriptions: BrokerStats['subscriptions'] = [];
  const groups = new Set<Group>();
  for (const conn of conns.values()) {
    for (const sub of conn.subs.values()) {
      const head = engine.head(sub.topic);
      const g = sub.group;
      if (g) {
        if (groups.has(g)) continue;
        groups.add(g);
        const credit = g.members.reduce((n, m) => n + m.credit, 0);
        subscriptions.push({
          consumer: g.consumer,
          topic: g.topic,
          lag: head - g.cursor,
          credit,
          deliveries: g.tally.deliveries,
          delivered: g.tally.records,
        });
        continue;
      }
      subscriptions.push({
        consumer: conn.isolateId,
        topic: sub.topic,
        lag: head - sub.cursor,
        credit: sub.credit,
        deliveries: sub.tally.deliveries,
        delivered: sub.tally.records,
      });
    }
  }
  return {
    ports: [...conns.values()].map((c) => {
      const row: BrokerStats['ports'][number] = {
        isolate: c.isolateId,
        messages: { ...c.counts },
      };
      if (c.hub && c.pool !== undefined) row.hub = c.pool;
      return row;
    }),
    topics: [...topics].map(([topic, t]) => ({
      topic,
      records: t.records,
      bytes: t.bytes,
      head: engine.head(topic),
      retained: engine.retained(topic),
    })),
    subscriptions,
    rejected: { ...rejected },
    watches: watchStats(pools, watches),
  };
}

/** The watch figures, with each topic's member joins (point 48). */
function watchStats(pools: PoolBook, watches: WatchBook): WatchStats[] {
  const members = pools.memberCounts();
  const out = watches.stats();
  for (const w of out) {
    const n = members.get(w.topic);
    if (n !== undefined) w.members = n;
  }
  return out;
}
