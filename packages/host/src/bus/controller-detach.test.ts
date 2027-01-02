// What the controller tells the bus when an isolate suspends (ADR 0023,
// point 45): a stand-in bus that reports every `detach` it gets on a
// BroadcastChannel.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { createBusController } from './controller';
import type { BusController } from './controller-types';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';

const CHANNEL = 'isoloop-test-detach';

const recordingBus = URL.createObjectURL(
  new Blob(
    [
      `const log = new BroadcastChannel(${JSON.stringify(CHANNEL)});
      self.addEventListener('message', (e) => {
        if (!e.data) return;
        if (e.data.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: {} });
        if (e.data.t === 'detach') log.postMessage(e.data.p);
      });`,
    ],
    { type: 'text/javascript' },
  ),
);

const noop = (): void => {};
const controllers: BusController[] = [];
const channels: BroadcastChannel[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
  for (const ch of channels.splice(0)) ch.close();
});

async function setup() {
  let ready = false;
  const detached: unknown[] = [];
  const ch = new BroadcastChannel(CHANNEL);
  ch.addEventListener('message', (e: MessageEvent) => detached.push(e.data));
  channels.push(ch);
  const c = createBusController({
    workerUrl: recordingBus,
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: DEFAULT_SUPERVISOR_CONFIG,
    hostLagMs: () => 0,
    dev: false,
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
  return { c, detached };
}

const ALL = { publish: ['*'], subscribe: ['*'] };

describe('BusController.detach', () => {
  it('tells the bus a suspending isolate is suspended, visual or headless', async () => {
    const { c, detached } = await setup();
    c.connect('visual', ALL);
    c.connect('headless', ALL);
    c.connect('stopped', ALL);
    c.detach('visual', { suspended: true });
    c.detach('headless', { wake: true, suspended: true });
    c.detach('stopped');
    await vi.waitUntil(() => detached.length === 3);
    expect(detached).toEqual([
      { isolateId: 'visual', keepOffsets: true, suspended: true },
      { isolateId: 'headless', keepOffsets: true, wake: true, suspended: true },
      { isolateId: 'stopped', keepOffsets: true },
    ]);
  });
});
