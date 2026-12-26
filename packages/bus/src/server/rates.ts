// Turns two samples of the broker's cumulative delivery and port counters into
// per-second rates for `bus:metrics`. Pure, so rates.test.ts checks it without
// a worker.
import type { BusMetrics } from '@isoloop/protocol';
import type { BrokerStats } from '../broker/broker';
import type { PortCounts } from '../broker/connection';

/**
 * How much a cumulative counter grew between two samples. A counter that went
 * down was reset: an isolate restarted or reattached and got a new connection,
 * or a consumer subscribed again. Everything it holds then counts as new.
 */
export const since = (cur: number, prev: number | undefined): number =>
  prev !== undefined && cur >= prev ? cur - prev : cur;

/** Delivery rates per subscription and message rates per port, over `secs` seconds. */
export function deliveryRates(
  prev: Pick<BrokerStats, 'subscriptions' | 'ports'>,
  cur: Pick<BrokerStats, 'subscriptions' | 'ports'>,
  secs: number,
): Pick<BusMetrics, 'subscriptions'> & { ports: NonNullable<BusMetrics['ports']> } {
  const beforeSubs = new Map(prev.subscriptions.map((x) => [`${x.consumer}\0${x.topic}`, x]));
  const beforePorts = new Map(prev.ports.map((x) => [x.isolate, x.messages]));
  return {
    subscriptions: cur.subscriptions.map((x) => {
      const was = beforeSubs.get(`${x.consumer}\0${x.topic}`);
      // A reset counts from zero for both counters, so they stay paired.
      const reset = was !== undefined && x.deliveries < was.deliveries;
      const deliveries = reset ? x.deliveries : since(x.deliveries, was?.deliveries);
      const delivered = reset ? x.delivered : since(x.delivered, was?.delivered);
      return {
        consumer: x.consumer,
        topic: x.topic,
        lag: x.lag,
        credit: x.credit,
        deliveriesPerSec: deliveries / secs,
        recordsPerDelivery: deliveries > 0 ? delivered / deliveries : 0,
      };
    }),
    ports: cur.ports.map((x) => {
      const was = beforePorts.get(x.isolate);
      const d = (k: keyof PortCounts): number => since(x.messages[k], was?.[k]) / secs;
      const row: NonNullable<BusMetrics['ports']>[number] = {
        isolate: x.isolate,
        deliver: d('deliver'),
        publish: d('publish'),
        publishes: d('publishes'),
        result: d('result'),
        results: d('results'),
      };
      if (x.hub !== undefined) row.hub = x.hub;
      return row;
    }),
  };
}
