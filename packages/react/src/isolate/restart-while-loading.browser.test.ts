// A React pool member restarted while its module still loads (#741): only the
// new copy renders, its busy time holds none of the old one's work, and a
// member added later renders too.
import type { HostToIsolate } from '@isoloop/protocol';
import { afterEach, expect, it, vi } from 'vitest';

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

const at = (o: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((v, k) => (typeof v === 'object' && v ? Reflect.get(v, k) : undefined), o);

// The module takes 500 ms: right away, and in the middle of it.
it.each([[0], [250]])('restarted %i ms into a 500 ms load', async (ms) => {
  const worker = new Worker(new URL('../__fixtures__/busy-bootstrap.worker.ts', import.meta.url), {
    type: 'module',
  });
  workers.push(worker);
  const rendered: unknown[] = [];
  let billed = 0;
  let beats = 0;
  worker.addEventListener('message', (e: MessageEvent<unknown>) => {
    if (at(e.data, 't') === 'rendered') rendered.push(at(e.data, 'name'));
    if (at(e.data, 't') !== 'beat') return;
    beats++;
    billed += Number(at(e.data, 'p', 'members', 'a', 'busyMs') ?? 0);
  });
  const add = (isolate: string, config: { name: string; burnMs: number }): void => {
    const { port2 } = new MessageChannel();
    const init: HostToIsolate = {
      v: 1,
      t: 'init',
      isolate,
      p: {
        isolateId: isolate,
        protocol: { min: 1, max: 1 },
        renderFmt: 'isoloop-dom@1',
        config,
        grants: { publish: [], subscribe: [] },
        busPort: port2,
        heartbeatMs: 100,
        src: new URL('../__fixtures__/slow-load.tsx', import.meta.url).href,
      },
    };
    worker.postMessage(init, [port2]);
  };
  add('a', { name: 'old', burnMs: 200 });
  await new Promise((r) => setTimeout(r, ms));
  const stop: HostToIsolate = {
    v: 1,
    t: 'shutdown',
    isolate: 'a',
    p: { reason: 'stop', graceMs: 0 },
  };
  worker.postMessage(stop);
  // A task later, so the old copy's life has ended, as after the host's respawn.
  await new Promise((r) => setTimeout(r, 0));
  add('a', { name: 'new', burnMs: 0 });
  await vi.waitUntil(() => rendered.includes('new'), { timeout: 5000 });
  add('b', { name: 'later', burnMs: 0 });
  await vi.waitUntil(() => rendered.includes('later'), { timeout: 5000 });
  const before = beats;
  await vi.waitUntil(() => beats > before + 1, { timeout: 5000 });
  expect(rendered).not.toContain('old');
  expect(billed).toBeLessThan(100);
});
