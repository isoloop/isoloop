// The order in which the kernel hands out its events: at once, the inspection
// feed before the listeners, and the bus before the isolates.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { createKernel, type Kernel, type KernelConfig } from '../index';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const counter = new URL('../__fixtures__/counter.ts', import.meta.url).href;

/** A stand-in for any worker: it starts, and never says a word. */
const silent = URL.createObjectURL(new Blob([''], { type: 'text/javascript' }));

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.useRealTimers();
  document.body.replaceChildren();
});

function setup(config: KernelConfig): Kernel {
  const kernel = createKernel(config);
  kernels.push(kernel);
  return kernel;
}

function surface(): HTMLElement {
  const el = document.createElement('section');
  document.body.append(el);
  return el;
}

/** A kernel with a bus, where another isolate has already reported its events. */
function busy(): Kernel {
  const kernel = setup({
    contracts: { url: 'about:blank', list },
    workers: { isolateBootstrap: silent, bus: silent },
    routing: false,
  });
  kernel.spawn({ id: 'earlier', src: counter });
  return kernel;
}

/** Each causes one event, before it returns. */
const causes = [
  {
    name: 'a headless isolate loads',
    event: 'isolate:state',
    cause: (k: Kernel) => void k.spawn({ id: 'A', src: counter }),
  },
  {
    name: 'a visual isolate loads',
    event: 'isolate:state',
    cause: (k: Kernel) => void k.spawn({ id: 'A', src: counter, surface: surface() }),
  },
  { name: 'the bus crashes', event: 'bus:crash', cause: (k: Kernel) => k.debug.crashBus() },
] as const;

describe.each(causes)('an event, when $name', ({ event, cause }) => {
  /** Calls `fn` once, on the first event. */
  const once = (kernel: Kernel, fn: () => void): void => {
    const off = kernel.on(event, () => {
      off();
      fn();
    });
  };

  it('is heard before the call that caused it returns, also from inside a listener', () => {
    const kernel = busy();
    const log: string[] = [];
    once(kernel, () => {
      log.push(event);
      kernel.on('isolate:state', (e) => {
        if (e.id === 'nested') log.push(`nested ${e.state}`);
      });
      kernel.spawn({ id: 'nested', src: counter });
      log.push('spawn() returned');
      void kernel.stop('nested');
      log.push('stop() returned');
    });
    cause(kernel);
    log.push('the cause returned');
    expect(log).toEqual([
      event,
      'nested loading',
      'spawn() returned',
      'nested stopped',
      'stop() returned',
      'the cause returned',
    ]);
  });

  it('is told to the inspection feed first, so what a listener causes comes after it there', () => {
    const kernel = busy();
    const inspector = kernel.inspect();
    const read: string[] = [];
    const before = inspector.snapshot().events.length;
    inspector.on((m) => {
      if (m.t === 'event') read.push(`${m.p.event} ${String(m.p.data['id'])}`);
    });
    once(kernel, () => void kernel.spawn({ id: 'nested', src: counter }));
    cause(kernel);
    const about = event === 'bus:crash' ? 'undefined' : 'A';
    const expected = [`${event} ${about}`, 'isolate:state nested'];
    // Both what a reader gets as it happens and the recent events kept for later ones.
    expect(read).toEqual(expected);
    const kept = inspector.snapshot().events.slice(before);
    expect(kept.map((e) => `${e.event} ${String(e.data['id'])}`)).toEqual(expected);
  });

  it('reaches the listeners there are now: on() and off() from a listener count for it', () => {
    const kernel = busy();
    const heard: string[] = [];
    once(kernel, () => {
      heard.push('first');
      off();
      kernel.on(event, () => heard.push('added'));
    });
    const off = kernel.on(event, () => heard.push('removed'));
    kernel.on(event, () => heard.push('last'));
    cause(kernel);
    expect(heard).toEqual(['first', 'last', 'added']);
  });
});

it('hands over what stop() causes before it returns, for the isolate the event is about', () => {
  const kernel = setup({ workers: { isolateBootstrap: bootstrap } });
  const log: string[] = [];
  kernel.on('isolate:state', (e) => {
    log.push(e.state);
    if (e.state !== 'loading') return;
    void kernel.stop('A');
    log.push('stop() returned');
  });
  kernel.spawn({ id: 'A', src: counter });
  expect(log).toEqual(['loading', 'stopped', 'stop() returned']);
});

it('judges the bus before the isolates when all run out of time in one check', () => {
  // On a faked clock the workers start at the same moment, and none ever says
  // `ready`: the same check finds them all too late.
  vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
  const kernel = setup({
    contracts: { url: 'about:blank', list },
    workers: { isolateBootstrap: silent, bus: silent },
    heartbeat: { readyTimeoutMs: 1000 },
    routing: false,
  });
  const crashes: string[] = [];
  const times = new Set<number>();
  const crashed = (who: string, reason: string): void => {
    crashes.push(`${who}: ${reason}`);
    times.add(performance.now());
  };
  kernel.on('isolate:crash', (e) => crashed(e.id, e.reason));
  kernel.on('bus:crash', (e) => crashed('bus', e.reason));
  kernel.spawn({ id: 'headless', src: counter });
  kernel.spawn({ id: 'visual', src: counter, surface: surface() });
  vi.advanceTimersByTime(1200);
  expect(crashes).toEqual([
    'bus: ready_timeout',
    'headless: ready_timeout',
    'visual: ready_timeout',
  ]);
  expect(times.size).toBe(1);
});

it('reports a crash of a shared worker one member at a time, the one it was aimed at first', async () => {
  const kernel = setup({ workers: { isolateBootstrap: bootstrap } });
  kernel.spawn({ id: 'A', src: counter, pool: 'p' });
  kernel.spawn({ id: 'B', src: counter, pool: 'p' });
  kernel.spawn({ id: 'C', src: counter, pool: 'p', surface: surface() });
  await vi.waitUntil(() => kernel.isolates().every((i) => i.state === 'running'), {
    timeout: 5000,
  });
  const log: string[] = [];
  kernel.on('isolate:state', (e) => log.push(`${e.id} ${e.state}`));
  kernel.on('isolate:crash', (e) => log.push(`${e.id} crash`));
  // B isn't the first in the list: it comes first because the crash is its own.
  await kernel.inspect().kill('B');
  expect(log).toEqual(
    ['B', 'A', 'C'].flatMap((id) => [`${id} crashed`, `${id} crash`, `${id} restarting`]),
  );
});
