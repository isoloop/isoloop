// A pool's hub on the controller (ADR 0023, points 35, 36, 42, 44): a
// stand-in bus reports every `attach` and `detach` it gets on a
// BroadcastChannel, ports left out.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { createBusController } from './controller';
import type { BusController } from './controller-types';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';

const CHANNEL = 'isoloop-test-hub';

const recordingBus = URL.createObjectURL(
  new Blob(
    [
      `const log = new BroadcastChannel(${JSON.stringify(CHANNEL)});
      self.addEventListener('message', (e) => {
        if (!e.data) return;
        if (e.data.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: {} });
        if (e.data.t === 'attach') {
          const { port, ...rest } = e.data.p;
          log.postMessage({ t: 'attach', p: rest });
        }
        if (e.data.t === 'detach') log.postMessage({ t: 'detach', p: e.data.p });
      });`,
    ],
    { type: 'text/javascript' },
  ),
);

type Logged = { t: 'attach' | 'detach'; p: Record<string, unknown> };

const noop = (): void => {};
const controllers: BusController[] = [];
const channels: BroadcastChannel[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
  for (const ch of channels.splice(0)) ch.close();
});

async function setup() {
  let ready = 0;
  const logged: Logged[] = [];
  const reattached: string[] = [];
  const ch = new BroadcastChannel(CHANNEL);
  ch.addEventListener('message', (e: MessageEvent<Logged>) => logged.push(e.data));
  channels.push(ch);
  const c = createBusController({
    workerUrl: recordingBus,
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: {
      ...DEFAULT_SUPERVISOR_CONFIG,
      backoff: { ...DEFAULT_SUPERVISOR_CONFIG.backoff, initialMs: 10, maxMs: 10 },
    },
    hostLagMs: () => 0,
    dev: false,
    events: {
      ready: () => {
        ready++;
      },
      recovered: noop,
      degraded: noop,
      crash: noop,
      restart: noop,
      failed: noop,
      metrics: noop,
      reattach: (id) => reattached.push(id),
      wake: noop,
      seed: noop,
      orphaned: noop,
    },
  });
  controllers.push(c);
  await vi.waitUntil(() => ready === 1);
  return { c, logged, reattached, ready: () => ready };
}

const attaches = (logged: Logged[]): Record<string, unknown>[] =>
  logged.filter((x) => x.t === 'attach').map((x) => x.p);

describe('BusController.connectHub', () => {
  it('attaches the pool’s hub with its own id, and hands its worker the port', async () => {
    const { c, logged } = await setup();
    const ports: [MessagePort, boolean][] = [];
    c.connectHub('p', (port, reattach) => ports.push([port, reattach]));
    await vi.waitUntil(() => attaches(logged).length === 1);
    const [a] = attaches(logged);
    expect(a).toMatchObject({ pool: 'p', hub: true, grants: { publish: [], subscribe: [] } });
    expect(String(a?.['isolateId'])).toMatch(/^isoloop:hub:p:\d+$/);
    expect(a).not.toHaveProperty('reattach');
    expect(ports).toHaveLength(1);
    expect(ports[0]?.[0]).toBeInstanceOf(MessagePort);
    expect(ports[0]?.[1]).toBe(false);
  });

  it('gives each pool worker a hub of its own, and detaches it plainly', async () => {
    const { c, logged } = await setup();
    const end1 = c.connectHub('p', noop);
    c.connectHub('q', noop);
    await vi.waitUntil(() => attaches(logged).length === 2);
    end1();
    // A pool started again gets a new hub id.
    c.connectHub('p', noop);
    await vi.waitUntil(() => attaches(logged).length === 3 && logged.some((x) => x.t === 'detach'));
    const ids = attaches(logged).map((a) => a['isolateId']);
    expect(new Set(ids).size).toBe(3);
    const detach = logged.find((x) => x.t === 'detach');
    expect(detach?.p).toEqual({ isolateId: ids[0], keepOffsets: true });
    end1(); // twice is a no-op
    await new Promise((r) => setTimeout(r, 50));
    expect(logged.filter((x) => x.t === 'detach')).toHaveLength(1);
  });

  it('a member’s attach names its pool and its instance token', async () => {
    const { c, logged } = await setup();
    c.connect('A', { publish: [], subscribe: ['*'] }, { pool: 'p', token: 't7' });
    c.connect('B', { publish: [], subscribe: ['*'] });
    await vi.waitUntil(() => attaches(logged).length === 2);
    expect(attaches(logged)).toEqual([
      { isolateId: 'A', grants: { publish: [], subscribe: ['*'] }, pool: 'p', token: 't7' },
      { isolateId: 'B', grants: { publish: [], subscribe: ['*'] } },
    ]);
  });

  it('after a bus restart, reattaches the hub itself and hands its worker the new port', async () => {
    const { c, logged, reattached, ready } = await setup();
    const ports: [MessagePort, boolean][] = [];
    c.connectHub('p', (port, reattach) => ports.push([port, reattach]));
    c.connect('A', { publish: [], subscribe: ['*'] }, { pool: 'p', token: 't1' });
    await vi.waitUntil(() => attaches(logged).length === 2);
    const hubId = attaches(logged)[0]?.['isolateId'];
    c.crash();
    await vi.waitUntil(() => ready() === 2 && ports.length === 2, { timeout: 3000 });
    // The hub isn't the kernel's to reattach: only the member is.
    expect(reattached).toEqual(['A']);
    expect(ports[1]?.[1]).toBe(true);
    expect(ports[1]?.[0]).not.toBe(ports[0]?.[0]);
    await vi.waitUntil(() => attaches(logged).length === 3);
    expect(attaches(logged)[2]).toMatchObject({
      isolateId: hubId,
      pool: 'p',
      hub: true,
      reattach: true,
    });
  });
});
