// #767: what is sent while a persistent topic seeds reaches the subscribers
// that already waited, from `latest` too. Against the real bus worker and
// OPFS, with subscribers on the host and in isolates on the real runtime.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import before from '../__fixtures__/seed-contracts-old';
import after from '../__fixtures__/seed-contracts-new';
import { GATE, LIVE, seedGo, seedNew, seedOld, seedOut } from '../__fixtures__/seed-topics';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const HISTORY = 3;
const kernels: Kernel[] = [];
let gate: BroadcastChannel;
let arrived = 0;

function start(contracts: { url: string; list: typeof before }): Kernel {
  const kernel = createKernel({
    contracts,
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
  });
  kernels.push(kernel);
  return kernel;
}

/** A kernel whose new topic is seeding, held open until `endSeed`, and what its isolates say. */
async function seeding() {
  const old = start({ url: url('../__fixtures__/seed-contracts-old.ts'), list: before });
  for (let i = 0; i < HISTORY; i++) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    await old.publish(seedOld, i);
  }
  await old.destroy();
  kernels.length = 0;
  const kernel = start({ url: url('../__fixtures__/seed-contracts-new.ts'), list: after });
  const said: unknown[] = [];
  const seeded: unknown[] = [];
  kernel.on('bus:seeded', (e) => seeded.push(e));
  return {
    kernel,
    said,
    /** Resolves once the isolate's own subscribe, and the host's before this call, reached the bus. */
    spawn: async (mode: string) => {
      if (said.length === 0) kernel.subscribe(seedOut, (r) => said.push(r.value));
      kernel.spawn({
        id: mode,
        src: url('../__fixtures__/seed-isolate.ts'),
        grants: { publish: ['*'], subscribe: ['*'] },
        config: { mode },
      });
      await vi.waitUntil(() => said.includes(`${mode} ready`), { timeout: 10_000 });
    },
    /** Ends the seed once the record sent during it is waiting in the bus. */
    endSeed: async () => {
      await vi.waitUntil(() => arrived === 1, { timeout: 10_000 });
      expect(seeded).toEqual([]);
      gate.postMessage('release');
      await vi.waitUntil(() => seeded.length === 1, { timeout: 10_000 });
    },
  };
}

beforeEach(() => {
  arrived = 0;
  gate = new BroadcastChannel(GATE);
  gate.addEventListener('message', (e) => {
    if (e.data === 'arrived') arrived++;
  });
});

afterEach(async () => {
  gate.close();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  // Persistent topics live in this origin's OPFS: start every test empty.
  const origin = await navigator.storage.getDirectory();
  await vi.waitUntil(() =>
    origin.removeEntry('isoloop', { recursive: true }).then(
      () => true,
      (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError',
    ),
  );
});

describe('sent while a topic seeds (#767)', () => {
  it('an isolate’s request is answered by an isolate responder from latest', async () => {
    const s = await seeding();
    await s.spawn('responder');
    await s.spawn('caller');
    void s.kernel.publish(seedGo, LIVE);
    await s.endSeed();
    await vi.waitUntil(() => s.said.length === 3, { timeout: 10_000 });
    expect(s.said.at(-1)).toBe(`caller answered ${LIVE}`);
  });

  it('an isolate’s request is answered by kernel.respond', async () => {
    const s = await seeding();
    s.kernel.respond(seedNew, (v) => v);
    await s.spawn('caller');
    void s.kernel.publish(seedGo, LIVE);
    await s.endSeed();
    await vi.waitUntil(() => s.said.length === 2, { timeout: 10_000 });
    expect(s.said.at(-1)).toBe(`caller answered ${LIVE}`);
  });

  it('a kernel.publish reaches latest subscribers in an isolate and on the host, once and without the history', async () => {
    const s = await seeding();
    const host: unknown[] = [];
    s.kernel.subscribe(seedNew, (r) => host.push(r.value));
    await s.spawn('listener');
    const sent = s.kernel.publish(seedNew, LIVE);
    await s.endSeed();
    await sent;
    await s.kernel.publish(seedNew, LIVE + 1);
    await vi.waitUntil(() => host.includes(LIVE + 1) && s.said.length >= 2, { timeout: 10_000 });
    await vi.waitUntil(() => s.said.includes(`listener got ${LIVE + 1}`), { timeout: 10_000 });
    expect(host).toEqual([LIVE, LIVE + 1]);
    expect(s.said).toEqual(['listener ready', `listener got ${LIVE}`, `listener got ${LIVE + 1}`]);
  });
});
