/** The bus's metrics: a sample every second, with the origin's storage use. */
import type { BusMetrics, BusToHost, TopicWatchMetrics } from '@isoloop/protocol';
import type { Broker } from '../broker/broker';
import type { BrokerStats } from '../broker/stats';
import type { WatchStats } from '../broker/watch';
import type { LogStorage } from '../engine/types';
import { deliveryRates } from './rates';

/** Storage use at or past this share of the quota counts as full (M2b task 14). */
const FULL = 1;

/** How often metrics are sampled and retention runs (design §6.2, §6.3). */
const METRICS_MS = 1000;

type MetricsOptions = {
  now: () => number;
  post: (msg: BusToHost) => void;
  /** Default `navigator.storage.estimate()`. */
  estimate?: (() => Promise<StorageEstimate>) | undefined;
};

/** A topic row's watcher figures (ADR 0023, point 25), once it has had a watch. */
function watchRow(w: WatchStats | undefined): { watch?: TopicWatchMetrics } {
  if (!w) return {};
  const { watches, liveKeys, records, values, members, snapshotKeys } = w;
  return {
    watch: {
      watches,
      liveKeys,
      transport: 'messages',
      records,
      values,
      ...(members === undefined ? {} : { members }),
      ...(snapshotKeys === undefined ? {} : { snapshotKeys }),
    },
  };
}

/** Posts metrics every second from now on, and runs retention with them. */
export function startMetrics(
  b: Broker,
  kind: LogStorage['kind'],
  { now, post, estimate = () => navigator.storage.estimate() }: MetricsOptions,
): void {
  let prev: BrokerStats = b.stats();
  let at = now();
  let storage: BusMetrics['storage'];
  /** Reads the origin's storage use: it goes into the next metrics, and tells the broker when it's full. */
  const sample = (): void => {
    if (kind !== 'opfs') return;
    estimate().then(
      (e) => {
        const usage = e.usage ?? 0;
        const quota = e.quota ?? 0;
        storage = { usage, quota };
        b.setStorageFull(quota > 0 && usage >= quota * FULL);
      },
      () => {},
    );
  };
  sample();
  setInterval(() => {
    sample();
    b.compact();
    const stats = b.stats();
    const t = now();
    const secs = Math.max(0.001, (t - at) / 1000);
    const before = new Map(prev.topics.map((x) => [x.topic, x]));
    const watched = new Map(stats.watches.map((x) => [x.topic, x]));
    const metrics: BusMetrics = {
      topics: stats.topics.map((x) => ({
        topic: x.topic,
        recordsPerSec: (x.records - (before.get(x.topic)?.records ?? 0)) / secs,
        bytesPerSec: (x.bytes - (before.get(x.topic)?.bytes ?? 0)) / secs,
        head: x.head,
        retained: x.retained,
        ...watchRow(watched.get(x.topic)),
      })),
      ...deliveryRates(prev, stats, secs),
      rejected: stats.rejected,
      ...(storage ? { storage } : {}),
    };
    prev = stats;
    at = t;
    post({ v: 1, t: 'metrics', p: metrics });
  }, METRICS_MS);
}
