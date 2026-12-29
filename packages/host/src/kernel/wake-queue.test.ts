// An isolate restarted while it waits in the wake queue (#797): the restart
// takes it out of the queue, so its next sleep is like any other.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKernel, type Kernel, type KernelEvents } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;

const kernels: Kernel[] = [];
const channels: BroadcastChannel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  for (const ch of channels.splice(0)) ch.close();
});

const until = (fn: () => boolean) => vi.waitUntil(fn, { timeout: 5000, interval: 20 });

/** `A` holds the only wake slot for as long as `gate` isn't opened; `B` is asleep behind it. */
async function setup() {
  const kernel = createKernel({
    workers: {
      isolateBootstrap: `${url('../../../runtime/src/bootstrap.ts')}?worker_file&type=module`,
    },
    suspend: { maxConcurrentWakes: 1 },
  });
  kernels.push(kernel);
  const states: KernelEvents['isolate:state'][] = [];
  kernel.on('isolate:state', (e) => states.push(e));
  const state = (id: string) => kernel.isolates().find((s) => s.id === id)?.state;
  const reaches = (id: string, want: string) => until(() => state(id) === want);
  const gate = new BroadcastChannel('isoloop-test-gate');
  channels.push(gate);
  /** Lets `A` finish loading; repeated, since its worker may not listen yet. */
  const openA = () =>
    until(() => {
      gate.postMessage('open');
      return state('A') !== 'loading';
    });

  const suspend = { whenIdle: { afterMs: 100 } };
  kernel.spawn({ id: 'A', src: url('../__fixtures__/gated.ts'), suspend });
  kernel.spawn({ id: 'B', src: url('../__fixtures__/idle.ts'), suspend });
  await openA();
  await reaches('A', 'suspended');
  await reaches('B', 'suspended');
  // Until its old worker has ended, a resumed isolate doesn't start and takes no slot.
  await until(() => kernel.debug.workers().live === 0);

  void kernel.resume('A'); // takes the only slot, and keeps it until openA()
  void kernel.resume('B'); // waits in the queue
  expect([state('A'), state('B')]).toEqual(['loading', 'suspended']);
  void kernel.restart('B'); // starts outside it
  const restarted = states.length;
  const ofB = () =>
    states
      .slice(restarted)
      .filter((e) => e.id === 'B')
      .map((e) => e.state);
  /** The states `B` goes through once it's asleep again. Read from the events: it may run for less than a poll takes. */
  const asleepAgain = async () => {
    await until(() => ofB().includes('suspended'));
    const asleep = ofB().indexOf('suspended') + 1;
    expect(ofB()[asleep - 2]).toBe('running');
    return () => ofB().slice(asleep);
  };
  return { kernel, openA, state, asleepAgain };
}

describe('an isolate restarted while it waits to wake', () => {
  it('wakes from its next sleep when it is resumed', async () => {
    const { kernel, openA, asleepAgain } = await setup();
    // The queue is gone through while `B` is awake.
    await openA();
    const ofB = await asleepAgain();
    void kernel.resume('B');
    // One wake, up to the sleep after it.
    await until(() => ofB().includes('suspended'));
    expect(ofB()).toEqual(['loading', 'running', 'suspended']);
  });

  it("isn't woken from its next sleep by the wake it was restarted out of", async () => {
    const { openA, state, asleepAgain } = await setup();
    const ofB = await asleepAgain();
    // The queue is gone through only now that `B` is asleep.
    expect(state('A')).toBe('loading');
    await openA();
    // Many of the kernel's 50 ms ticks, each of which starts what is queued.
    await new Promise((r) => setTimeout(r, 500));
    expect(ofB()).toEqual([]);
  });
});
