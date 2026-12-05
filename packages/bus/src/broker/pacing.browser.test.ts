// Adaptive delivery in a real bus worker, in all three engines (ADR 0028,
// decisions 2 and 5): the gap between deliveries on a stream that stays busy,
// against a 0 ms window. Browsers raise a timer set from inside another timer
// to at least 4 ms after a few rounds, so the window there is about 4 ms.
import type { BusToIsolate, DeliveryConfig, HostToBus, TopicConfig } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { topicConfig } from '../contracts/topic';

const TOPICS: TopicConfig[] = list.topics.map(topicConfig);
const RECORDS = 300;
/** Time between publishes. */
const GAP_MS = 0.4;

const noop = (): void => {};

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

/** Publishes one record per task and returns when each `deliver` reached the subscriber. */
async function stream(delivery?: DeliveryConfig) {
  const worker = new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
  workers.push(worker);
  const send = (msg: HostToBus, transfer: Transferable[] = []): void => {
    worker.postMessage(msg, transfer);
  };
  send({
    v: 1,
    t: 'boot',
    p: {
      contractsUrl: new URL('../__fixtures__/contracts.ts', import.meta.url).href,
      topics: TOPICS,
      heartbeatMs: 50,
      ...(delivery ? { delivery } : {}),
    },
  });
  const grants = { publish: ['*'], subscribe: ['*'] };
  const port = (isolateId: string): MessagePort => {
    const { port1, port2 } = new MessageChannel();
    send({ v: 1, t: 'attach', p: { isolateId, grants, port: port2 } }, [port2]);
    port1.start();
    return port1;
  };
  const pub = port('P');
  const sub = port('S');
  const arrivals: number[] = [];
  let records = 0;
  let subscribed = false;
  sub.addEventListener('message', (e: MessageEvent<BusToIsolate>) => {
    if (e.data.t === 'result') subscribed = true;
    if (e.data.t !== 'deliver') return;
    arrivals.push(performance.now());
    records += e.data.p.records.length;
  });
  sub.postMessage({ v: 1, t: 'subscribe', id: 's', p: { topic: 'notes.v1', from: 'latest' } });
  await vi.waitUntil(() => subscribed, { timeout: 5000 });

  // One publish per task, as an app's event handlers publish.
  const tick = new MessageChannel();
  let wake: () => void = noop;
  tick.port1.addEventListener('message', () => wake());
  tick.port1.start();
  const next = () =>
    new Promise<void>((resolve) => {
      wake = resolve;
      tick.port2.postMessage(0);
    });
  // About 2,500 records a second: slower than the bus can take them, so they
  // don't pile up in its inbox and the window, not the 64 cap, decides.
  const start = performance.now();
  for (let i = 0; i < RECORDS;) {
    if (performance.now() >= start + i * GAP_MS) {
      pub.postMessage({
        v: 1,
        t: 'publish',
        id: `p${i}`,
        p: { topic: 'notes.v1', value: { text: `${i}` } },
      });
      i++;
    }
    // oxlint-disable-next-line no-await-in-loop -- one publish per task
    await next();
  }
  await vi.waitUntil(() => records === RECORDS, { timeout: 10_000 });
  // The gaps between deliveries while the stream ran, past the first few.
  const gaps = arrivals.slice(1).map((t, i) => t - (arrivals[i] ?? t));
  const steady = gaps.slice(8);
  steady.sort((a, b) => a - b);
  const median = steady[Math.floor(steady.length / 2)] ?? 0;
  return { delivers: arrivals.length, median };
}

describe('adaptive delivery in the bus worker', () => {
  it('groups a busy stream into fewer deliveries, about one per window', async () => {
    const off = await stream({ windowMs: 0 });
    const on = await stream();
    console.log(
      `[pacing] ${navigator.userAgent.match(/(Firefox|Chrome|Safari)\/[\d.]+/)?.[0] ?? 'browser'}: ` +
        `${RECORDS} records, one per task every ${GAP_MS} ms. 0 ms window: ${off.delivers} deliveries, median gap ${off.median.toFixed(2)} ms. ` +
        `Default window: ${on.delivers} deliveries, median gap ${on.median.toFixed(2)} ms.`,
    );
    expect(on.delivers).toBeLessThan(off.delivers);
    // A busy stream's window: about 1 ms at first, about 4 ms once the
    // browser clamps the nested timer; never near a frame.
    expect(on.median).toBeGreaterThanOrEqual(0.5);
    expect(on.median).toBeLessThan(12);
  });
});
