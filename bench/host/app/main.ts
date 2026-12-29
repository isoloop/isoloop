// The host bench's page. Each case makes a kernel of its own, times one of the
// kernel's jobs and answers with operations per second. Only the public API of
// `@isoloop/host` is used, so the same page runs on any version of the kernel.
import { createKernel, type Kernel, type KernelConfig } from '@isoloop/host';
import isolates from 'virtual:isoloop/isolates';
import workers from 'virtual:isoloop/workers';
import list, { payload, stream, toHost, toIsolate } from './contracts';
import contractsUrl from './contracts?isolate';
import type { BusRole } from './isolates/bus';
import { inWindow } from './window';

/** Operations per second, by metric. */
export type Figures = Record<string, number>;

declare global {
  interface Window {
    hostBench: { cases: string[]; run(name: string): Promise<Figures> };
  }
}

const CALLS = 10_000;
const RECORDS = 20_000;
const WINDOW = 100;
/** Isolates started, restarted and woken, one at a time. */
const LIFE = 20;
/** Isolates the 50 ms check goes over, in 4 pools: the kernel keeps one entry per isolate either way. */
const CHECKED = 100;
const CHECKS = 10_000;
/** Isolates waiting to wake, and how often each is asked to. */
const SLEEPERS = 50;
const ASKS = 400;
/** The kernel's own check runs this often. */
const CHECK_MS = 50;
/** The kernel lets 1,000 calls wait while no bus runs, its own publish of the route among them. */
const LIMIT = 1000;
/** Publishes timed while they may still wait, and as many past the limit. */
const WAITING = 900;
/** Bus outages timed, each with a kernel of its own, after one that isn't. */
const OUTAGES = 20;
/** The kernel gives a suspended isolate's old worker 1 s to stop, then ends it. */
const OLD_WORKERS_MS = 1500;

const perSecond = (n: number, ms: number): number => (n / ms) * 1000;
const src = (name: string): string => new URL(isolates[name] ?? '', location.href).href;
const noBus: KernelConfig = { workers: { isolateBootstrap: workers.isolateBootstrap } };
const withBus: KernelConfig = { workers, contracts: { url: contractsUrl, list } };
const napping = { whenIdle: { afterMs: 50 } };

/** The first worker that crashed or wasn't ready in time. A restart takes time, so the figure is void. */
let crash = '';
function noCrash(): void {
  if (crash) throw new Error(`host bench: ${crash}`);
}

function newKernel(config: KernelConfig): Kernel {
  const k = createKernel(config);
  k.on('isolate:crash', (e) => (crash ||= `${e.id} crashed (${e.reason}): ${e.message}`));
  k.on('bus:crash', (e) => (crash ||= `the bus crashed (${e.reason}): ${e.message}`));
  return k;
}

/** Resolves once `done()` holds, asked every 5 ms. No figure is timed with it. */
async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = performance.now() + 60_000;
  while (!done()) {
    noCrash();
    if (performance.now() > deadline) throw new Error(`host bench: waited 60 s for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling
    await new Promise((r) => setTimeout(r, 5));
  }
}

const allIn = (k: Kernel, state: string) => (): boolean =>
  k.isolates().every((i) => i.state === state);

/** Resolves once every isolate is suspended and its old worker is gone, so a wake doesn't meet it. */
async function asleep(k: Kernel): Promise<void> {
  await until('all isolates to be suspended', allIn(k, 'suspended'));
  await new Promise((r) => setTimeout(r, OLD_WORKERS_MS));
}

/** Resolves at the isolate's next `isolate:ready`. */
const ready = (k: Kernel, id: string): Promise<void> =>
  new Promise((resolve) => {
    const off = k.on('isolate:ready', (e) => {
      if (e.id !== id) return;
      off();
      resolve();
    });
  });

/** Runs `job` for each id, one at a time, up to its `isolate:ready`. */
async function oneByOne(
  k: Kernel,
  ids: readonly string[],
  job: (id: string) => unknown,
): Promise<number> {
  const t0 = performance.now();
  for (const id of ids) {
    const started = ready(k, id);
    job(id);
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    await started;
  }
  return perSecond(ids.length, performance.now() - t0);
}

const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `i${i}`);

const spawnBus = (k: Kernel, config: BusRole): unknown =>
  k.spawn({
    id: 'peer',
    src: src('bus'),
    config,
    grants: { publish: ['host-bench.*'], subscribe: ['host-bench.*'] },
  });

/** Counts calls: `hit` for each one, `perSec` from the first to the last of `total`. */
function meter(total: number): { hit: () => void; perSec: Promise<number> } {
  let n = 0;
  let first = 0;
  let end!: (v: number) => void;
  const perSec = new Promise<number>((r) => (end = r));
  return {
    hit: () => {
      if (n++ === 0) first = performance.now();
      if (n === total) end(perSecond(total - 1, performance.now() - first));
    },
    perSec,
  };
}

const CASES: Record<string, () => Promise<Figures>> = {
  async subscribe() {
    const k = newKernel(withBus);
    const m = meter(RECORDS);
    k.subscribe(stream, m.hit);
    spawnBus(k, { role: 'publish', total: RECORDS, window: 500 });
    const delivered = await m.perSec;
    await k.destroy();
    return { 'subscribe: records delivered to the host': delivered };
  },

  async request() {
    const k = newKernel(withBus);
    spawnBus(k, { role: 'answer', total: 0, window: 0 });
    // The first answers show that the isolate and the bus are up.
    await inWindow(WINDOW, WINDOW, (seq) => k.request(toIsolate, payload(seq)));
    const t0 = performance.now();
    await inWindow(CALLS, WINDOW, (seq) => k.request(toIsolate, payload(seq)));
    const answered = perSecond(CALLS, performance.now() - t0);
    await k.destroy();
    return { 'request: answered by an isolate': answered };
  },

  async respond() {
    const k = newKernel(withBus);
    const m = meter(CALLS);
    k.respond(toHost, (value) => {
      m.hit();
      return value;
    });
    spawnBus(k, { role: 'request', total: CALLS, window: WINDOW });
    const handled = await m.perSec;
    await k.destroy();
    return { 'respond: requests handled by the host': handled };
  },

  async life() {
    const k = newKernel(noBus);
    const ids = names(LIFE);
    const spawn = await oneByOne(k, ids, (id) => k.spawn({ id, src: src('idle') }));
    const restart = await oneByOne(k, ids, (id) => k.restart(id));
    await k.destroy();
    return { 'spawn, to ready': spawn, 'restart, to ready': restart };
  },

  async wake() {
    const k = newKernel(noBus);
    const ids = names(LIFE);
    for (const id of ids) k.spawn({ id, src: src('idle'), suspend: napping });
    await asleep(k);
    const wake = await oneByOne(k, ids, (id) => k.resume(id));
    await k.destroy();
    return { 'wake, to ready': wake };
  },

  /** `kernel.resume` while the one place to start in is taken, then the queue emptying. */
  async 'wake queue'() {
    const k = newKernel({ ...noBus, suspend: { maxConcurrentWakes: 1 } });
    const ids = names(SLEEPERS);
    for (const id of ids) k.spawn({ id, src: src('idle'), suspend: napping });
    k.spawn({ id: 'slow', src: src('slow'), suspend: napping });
    await asleep(k);
    const woken = new Set<string>();
    let first = 0;
    let last = 0;
    k.on('isolate:ready', (e) => {
      last = performance.now();
      if (e.id === 'slow') first = last;
      else woken.add(e.id);
    });
    await k.resume('slow');
    const t0 = performance.now();
    for (let i = 0; i < ASKS; i++) for (const id of ids) void k.resume(id);
    const asked = perSecond(SLEEPERS * ASKS, performance.now() - t0);
    const states = new Map(k.isolates().map((i) => [i.id, i.state]));
    if (states.get('slow') !== 'loading' || ids.some((id) => states.get(id) !== 'suspended'))
      throw new Error('host bench: the wakes did not have to wait');
    await until('the queue to empty', () => woken.size === SLEEPERS);
    const drained = perSecond(SLEEPERS, last - first);
    await k.destroy();
    return { 'resume calls, no free place': asked, 'queued wakes, one place': drained };
  },

  /** The check the kernel runs every 50 ms, called in a loop. */
  async check() {
    const checks: (() => void)[] = [];
    const real = window.setInterval;
    // The kernel sets its timer in `createKernel`: note every one that has the check's interval.
    window.setInterval = new Proxy(real, {
      apply(target, self, args: Parameters<typeof real>) {
        const [fn, ms] = args;
        if (ms === CHECK_MS && typeof fn === 'function')
          checks.push(() => {
            Reflect.apply(fn, undefined, []);
          });
        return Reflect.apply(target, self, args);
      },
    });
    let k: Kernel;
    try {
      k = newKernel(withBus);
    } finally {
      window.setInterval = real;
    }
    const [check] = checks;
    if (!check || checks.length > 1)
      throw new Error(`host bench: ${checks.length} timers of ${CHECK_MS} ms, expected 1`);
    names(CHECKED).forEach((id, i) => k.spawn({ id, src: src('idle'), pool: `p${i % 4}` }));
    await until('all isolates to run', allIn(k, 'running'));
    const t0 = performance.now();
    for (let i = 0; i < CHECKS; i++) check();
    const checked = perSecond(CHECKS, performance.now() - t0);
    await k.destroy();
    return { [`50 ms check, ${CHECKED} isolates`]: checked };
  },

  async 'no bus'() {
    await outage();
    let waiting = 0;
    let refused = 0;
    for (let i = 0; i < OUTAGES; i++) {
      // oxlint-disable-next-line no-await-in-loop -- one kernel at a time
      const ms = await outage();
      waiting += ms.waiting;
      refused += ms.refused;
    }
    return {
      'publish, no bus: waiting': perSecond(WAITING * OUTAGES, waiting),
      'publish, no bus: refused': perSecond(WAITING * OUTAGES, refused),
    };
  },
};

/** Publishes while the bus worker is down and its restart is a minute away: how long the ones that wait and the refused ones took, in ms. */
async function outage(): Promise<{ waiting: number; refused: number }> {
  const bus = URL.createObjectURL(
    new Blob(["throw new Error('host bench: no bus')"], { type: 'text/javascript' }),
  );
  // Its bus crashes on purpose.
  const k = createKernel({
    ...withBus,
    workers: { ...workers, bus },
    supervisor: { backoff: { initialMs: 60_000, maxMs: 60_000 } },
  });
  await new Promise<void>((resolve) => k.on('bus:crash', () => resolve()));
  const outcomes = Array.from({ length: LIMIT + WAITING }, () => 'waiting');
  const publish = (seq: number): void => {
    k.publish(stream, payload(seq)).then(
      () => (outcomes[seq] = 'published'),
      () => (outcomes[seq] = 'refused'),
    );
  };
  const t0 = performance.now();
  for (let i = 0; i < WAITING; i++) publish(i);
  const waiting = performance.now() - t0;
  for (let i = WAITING; i < LIMIT; i++) publish(i);
  const t1 = performance.now();
  for (let i = LIMIT; i < LIMIT + WAITING; i++) publish(i);
  const refused = performance.now() - t1;
  // Time for every refusal to arrive, while the others still wait.
  await new Promise((r) => setTimeout(r, 20));
  const settled = [...outcomes];
  await k.destroy();
  URL.revokeObjectURL(bus);
  if (settled.slice(0, WAITING).some((s) => s !== 'waiting'))
    throw new Error('host bench: a publish did not wait for the bus');
  if (settled.slice(LIMIT).some((s) => s !== 'refused'))
    throw new Error('host bench: a publish past the limit was not refused');
  return { waiting, refused };
}

window.hostBench = {
  cases: Object.keys(CASES),
  run: async (name) => {
    const run = CASES[name];
    if (!run) throw new Error(`host bench: no case "${name}"`);
    const figures = await run();
    noCrash();
    return figures;
  },
};
document.body.dataset['ready'] = String(crossOriginIsolated);
