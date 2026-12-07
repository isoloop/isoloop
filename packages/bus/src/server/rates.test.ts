import { describe, expect, it } from 'vitest';
import { deliveryRates, since } from './rates';

const counts = (n: number) => ({ deliver: n, publish: n, publishes: n, result: n, results: n });
const sub = (deliveries: number, delivered: number) => ({
  consumer: 'c',
  topic: 't.v1',
  lag: 0,
  credit: 10,
  deliveries,
  delivered,
});

describe('since', () => {
  it('is the growth between two samples', () => {
    expect(since(15, 10)).toBe(5);
    expect(since(7, undefined)).toBe(7);
  });

  it('counts a counter that went down as reset, never negative', () => {
    expect(since(3, 500)).toBe(3);
    expect(since(0, 500)).toBe(0);
  });
});

describe('deliveryRates', () => {
  it('labels a pool’s hub row with its pool, and no other row (ADR 0023, point 35)', () => {
    const r = deliveryRates(
      { subscriptions: [], ports: [] },
      {
        subscriptions: [],
        ports: [
          { isolate: 'A', messages: counts(2) },
          { isolate: 'isoloop:hub:p:1', messages: counts(2), hub: 'p' },
        ],
      },
      1,
    );
    expect(r.ports[0]).not.toHaveProperty('hub');
    expect(r.ports[1]).toMatchObject({ isolate: 'isoloop:hub:p:1', hub: 'p' });
  });

  it('gives rates per second from two samples', () => {
    const r = deliveryRates(
      { subscriptions: [sub(10, 100)], ports: [{ isolate: 'A', messages: counts(10) }] },
      { subscriptions: [sub(20, 300)], ports: [{ isolate: 'A', messages: counts(30) }] },
      2,
    );
    expect(r.subscriptions[0]).toMatchObject({ deliveriesPerSec: 5, recordsPerDelivery: 20 });
    expect(r.ports[0]).toMatchObject({ isolate: 'A', deliver: 10, publish: 10, results: 10 });
  });

  it('a port that restarted between samples counts from zero', () => {
    const r = deliveryRates(
      { subscriptions: [], ports: [{ isolate: 'A', messages: counts(500) }] },
      { subscriptions: [], ports: [{ isolate: 'A', messages: counts(4) }] },
      1,
    );
    expect(r.ports[0]).toMatchObject({
      deliver: 4,
      publish: 4,
      publishes: 4,
      result: 4,
      results: 4,
    });
  });

  it('a subscription made again between samples counts from zero, both counters together', () => {
    const r = deliveryRates(
      { subscriptions: [sub(50, 3000)], ports: [] },
      { subscriptions: [sub(2, 6)], ports: [] },
      1,
    );
    expect(r.subscriptions[0]).toMatchObject({ deliveriesPerSec: 2, recordsPerDelivery: 3 });
  });

  it('nothing delivered gives 0 records per delivery', () => {
    const r = deliveryRates(
      { subscriptions: [sub(5, 50)], ports: [] },
      { subscriptions: [sub(5, 50)], ports: [] },
      1,
    );
    expect(r.subscriptions[0]).toMatchObject({ deliveriesPerSec: 0, recordsPerDelivery: 0 });
  });
});
