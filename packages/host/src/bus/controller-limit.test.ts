// The host's calls waiting for a bus (ADR 0007, decision 4, step 6): publishes
// and requests share one limit (#675). A stand-in bus takes calls and answers
// none; once it has crashed, the next one doesn't start within the test.
import type { CallResult } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';
import { createBusController } from './controller';
import type { BusController } from './controller-types';

const silentBus = URL.createObjectURL(
  new Blob(
    [
      `self.addEventListener('message', (e) => {
        if (e.data?.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: {} });
      });`,
    ],
    { type: 'text/javascript' },
  ),
);

const noop = (): void => {};
const controllers: BusController[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
});

const LIMIT = 3;

/** A controller whose bus runs, with room for `LIMIT` calls once it doesn't. */
async function setup() {
  let ready = false;
  const c = createBusController({
    workerUrl: silentBus,
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: {
      ...DEFAULT_SUPERVISOR_CONFIG,
      backoff: { initialMs: 60_000, factor: 1, maxMs: 60_000 },
    },
    dev: false,
    inboxLimit: LIMIT,
    events: {
      ready: () => {
        ready = true;
      },
      recovered: noop,
      degraded: noop,
      crash: noop,
      restart: noop,
      failed: noop,
      metrics: noop,
      reattach: noop,
      wake: noop,
      seed: noop,
      orphaned: noop,
    },
  });
  controllers.push(c);
  await vi.waitUntil(() => ready);
  return c;
}

const publish = (c: BusController): Promise<CallResult> => c.publish('count.v1', undefined, 1);
const request = (c: BusController): Promise<CallResult> =>
  c.request('count.v1', undefined, 1, { timeoutMs: 1000 }).result;

/** `'waiting'` while a call hasn't settled, else its error's code. */
const now = (call: Promise<CallResult>): Promise<string> =>
  Promise.race([
    call.then((r) => (r.ok ? 'ok' : r.error.code)),
    new Promise<string>((r) => setTimeout(r, 20, 'waiting')),
  ]);

describe('the limit on calls waiting for a bus', () => {
  it.each([
    ['requests', [request, request, request]],
    ['publishes', [publish, publish, publish]],
    ['both', [publish, request, publish]],
  ])('full of %s, it rejects a publish and a request', async (_name, calls) => {
    const c = await setup();
    c.crash();
    const waiting = calls.map((call) => call(c));
    expect(await now(publish(c))).toBe('bus_unavailable');
    expect(await now(request(c))).toBe('bus_unavailable');
    expect(await Promise.all(waiting.map(now))).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it('calls the old bus never answered count, of either kind', async () => {
    const c = await setup();
    const sent = [request(c), request(c), publish(c)];
    c.crash();
    expect(await now(publish(c))).toBe('bus_unavailable');
    expect(await now(request(c))).toBe('bus_unavailable');
    expect(await Promise.all(sent.map(now))).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it("a cancelled request makes room, and what isn't a call takes none", async () => {
    const c = await setup();
    c.crash();
    c.connect('X', { publish: [], subscribe: [] });
    const cancelled = c.request('count.v1', undefined, 1, { timeoutMs: 1000 });
    const waiting = [publish(c), request(c)];
    expect(await now(publish(c))).toBe('bus_unavailable');
    cancelled.cancel();
    expect(await now(publish(c))).toBe('waiting');
    expect(await Promise.all(waiting.map(now))).toEqual(['waiting', 'waiting']);
  });

  it("a call whose value couldn't be copied takes none, once the bus it was made on is gone", async () => {
    const c = await setup();
    const bad = [
      c.publish('count.v1', undefined, noop),
      c.request('count.v1', undefined, noop, { timeoutMs: 1000 }).result,
    ];
    expect(await Promise.all(bad.map(now))).toEqual(['not_encodable', 'not_encodable']);
    c.crash();
    const waiting = [publish(c), request(c), publish(c)];
    expect(await Promise.all(waiting.map(now))).toEqual(['waiting', 'waiting', 'waiting']);
  });
});
