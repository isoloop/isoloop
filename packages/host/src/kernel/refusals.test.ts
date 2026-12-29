// What `createKernel` and `spawn` refuse, on the page: which fault wins where
// the browser, the components and the agents meet the config's rules, and that
// a refusal leaves nothing behind. Each rule, and the order among them, is in
// config-rules.node.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { told } from '../__fixtures__/respond-contracts';
import {
  claimPools,
  createKernel,
  KernelError,
  type IsolateManifest,
  type Kernel,
  type KernelConfig,
} from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const src = url('../__fixtures__/counter.ts');
const contracts = { url: url('../__fixtures__/respond-contracts.ts'), list };
const workers = {
  isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
  bus: worker('../../../bus/src/worker.ts'),
};
const LONG = { timeout: 10_000 };

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.unstubAllGlobals();
});

function start(config: Partial<KernelConfig> = {}): Kernel {
  const kernel = createKernel({
    workers: { isolateBootstrap: workers.isolateBootstrap },
    ...config,
  });
  kernels.push(kernel);
  return kernel;
}

/** What `fn` throws while it runs, as `code: message`. */
function refusal(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof KernelError) return `${err.code}: ${err.message}`;
    return String(err);
  }
  return undefined;
}

/** A value the types refuse, as plain JS could pass it. */
const untyped = <T>(value: unknown): T =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- malformed on purpose
  value as T;

/** Counts the workers the page makes. */
function countWorkers(): { readonly made: number } {
  const count = { made: 0 };
  vi.stubGlobal(
    'Worker',
    class extends Worker {
      constructor(at: string | URL, o?: WorkerOptions) {
        super(at, o);
        count.made++;
      }
    },
  );
  return count;
}

const badComponents = { components: { 'no-dash': { tag: 'script' } } };
const unpaired = { workers };
const badHealthy = { supervisor: { healthyAfterMs: 0 } };
const badAgents = { agents: { expose: [told.name], timeoutMs: 0 } };
const notATool = { contracts, workers, agents: { expose: [told.name] } };

describe('a config with a fault', () => {
  const faults: [string, Partial<KernelConfig>, RegExp][] = [
    ['components', badComponents, /^invalid_config: .*no-dash/],
    ['contracts without a bus worker', { contracts }, /^invalid_config: `contracts` and/],
    ['a bus worker without contracts', unpaired, /^invalid_config: `contracts` and/],
    ['healthyAfterMs', badHealthy, /^invalid_config: supervisor\.healthyAfterMs/],
    ['agents', { contracts, workers, ...badAgents }, /^invalid_config: .*timeoutMs/],
    ['a topic that is no tool', notATool, /^not_exposable: /],
  ];

  it.each(faults)('%s: refused at once, with no worker and no listener', (_name, config, want) => {
    const made = countWorkers();
    const listen = vi.spyOn(EventTarget.prototype, 'addEventListener');
    expect(refusal(() => start(config))).toMatch(want);
    expect(made.made).toBe(0);
    expect(listen.mock.contexts.filter((t) => t === document || t === window)).toEqual([]);
  });

  it.each<[string, Partial<KernelConfig>, RegExp]>([
    ['components before contracts', { ...badComponents, ...unpaired }, /no-dash/],
    ['contracts before agents', { ...unpaired, ...badAgents }, /`contracts` and `workers\.bus`/],
    ['healthyAfterMs before agents', { ...badHealthy, ...badAgents }, /healthyAfterMs/],
    [
      'healthyAfterMs before a topic that is no tool',
      { ...notATool, ...badHealthy },
      /healthyAfterMs/,
    ],
    [
      'malformed agents before a topic that is no tool',
      { ...notATool, ...badAgents },
      /^invalid_config: .*timeoutMs/,
    ],
  ])('%s', (_name, config, want) => {
    expect(refusal(() => start(config))).toMatch(want);
  });

  it('a missing browser feature before all of it', () => {
    vi.stubGlobal('MessageChannel', undefined);
    expect(refusal(() => start({ ...badComponents, ...unpaired }))).toMatch(
      /^unsupported_browser: /,
    );
  });

  it('leaves the page fit for another kernel, and is refused again', () => {
    expect(refusal(() => start(badHealthy))).toMatch(/healthyAfterMs/);
    const kernel = start();
    expect(refusal(() => kernel.spawn({ id: 'A', src }))).toBeUndefined();
    expect(refusal(() => start(badHealthy))).toMatch(/healthyAfterMs/);
  });
});

describe('KernelConfig.sources', () => {
  it('are cloned once each to check them, and later changes to the object do nothing', () => {
    const clone = vi.spyOn(globalThis, 'structuredClone');
    const loader = url('../__fixtures__/source-loader.ts');
    const data = [{ a: 1 }, { b: 1 }];
    const sources: NonNullable<KernelConfig['sources']> = {
      one: { loader, data: data[0] },
      two: { loader, data: data[1] },
    };
    const kernel = start({ sources });
    expect(clone.mock.calls.map(([v]) => v)).toEqual(data);
    Reflect.set(sources, 'three', { loader });
    Reflect.deleteProperty(sources, 'one');
    expect(refusal(() => kernel.spawn({ id: 'A', src: 'three:x' }))).toMatch(/"three"/);
    expect(refusal(() => kernel.spawn({ id: 'A', src: 'one:x' }))).toBeUndefined();
  });
});

describe('a manifest with a fault', () => {
  const suspend = untyped<'never'>('sometimes');
  const visual = (): HTMLElement => document.createElement('div');
  const manifests: [string, () => IsolateManifest, RegExp][] = [
    ['headless', () => ({ id: 'A', src, suspend }), /^invalid_manifest: "A": unknown `suspend`/],
    [
      'visual',
      () => ({ id: 'A', src, surface: visual(), suspend }),
      /^invalid_manifest: "A": unknown `suspend`/,
    ],
    [
      'pooled',
      () => ({ id: 'A', src, surface: visual(), pool: 'p', suspend }),
      /^invalid_manifest: "A": unknown `suspend`/,
    ],
    [
      'pooled, holding `inspect`',
      () => ({
        id: 'A',
        src,
        surface: visual(),
        pool: 'p',
        grants: { publish: [], subscribe: [], inspect: true },
      }),
      /^invalid_config: "A": an isolate holding `inspect`/,
    ],
  ];

  it.each(manifests)(
    '%s: refused at once each time, by spawn and by a claimed one, with nothing left',
    (_name, manifest, want) => {
      const made = countWorkers();
      const kernel = start();
      const claimed = claimPools(kernel, 'balancer');
      const m = manifest();
      for (const spawn of [kernel.spawn, claimed.spawn, kernel.spawn])
        expect(refusal(() => spawn(m))).toMatch(want);
      expect(made.made).toBe(0);
      expect(kernel.isolates()).toEqual([]);
      expect(kernel.pools()).toEqual([]);
      expect(kernel.inspect().snapshot().events).toEqual([]);
      expect(m.surface?.shadowRoot ?? null).toBeNull();
      expect(m.surface?.childNodes.length ?? 0).toBe(0);
      // Its id is free.
      expect(refusal(() => kernel.spawn({ id: m.id, src }))).toBeUndefined();
      expect(kernel.isolates().map((s) => s.id)).toEqual(['A']);
    },
  );

  it('its fault comes before an id already in use', () => {
    const kernel = start();
    kernel.spawn({ id: 'A', src });
    expect(refusal(() => kernel.spawn({ id: 'A', src, suspend }))).toMatch(/unknown `suspend`/);
    expect(refusal(() => kernel.spawn({ id: 'A', src }))).toBe('Error: Isolate "A" already exists');
  });

  it('and before a bus that failed, which comes before an id already in use', async () => {
    const differ = { ...list, topics: list.topics.filter((t) => t.name !== told.name) };
    const kernel = start({ contracts: { ...contracts, list: differ }, workers });
    const failed = vi.fn();
    kernel.on('bus:failed', failed);
    kernel.spawn({ id: 'A', src });
    await vi.waitUntil(() => failed.mock.calls.length > 0, LONG);
    expect(refusal(() => kernel.spawn({ id: 'A', src, suspend }))).toMatch(/unknown `suspend`/);
    expect(refusal(() => kernel.spawn({ id: 'A', src }))).toMatch(/^bus_failed: /);
  });
});

describe("the supervisor's settings", () => {
  it('reach the bus worker and the isolates alike', async () => {
    const initialMs = 54_321;
    const kernel = start({
      contracts,
      workers,
      supervisor: { backoff: { initialMs, maxMs: 60_000 } },
    });
    const crashes: string[] = [];
    kernel.on('bus:crash', () => crashes.push('bus'));
    kernel.on('isolate:crash', (e) => crashes.push(e.id));
    kernel.spawn({ id: 'own', src });
    kernel.spawn({ id: 'pooled', src, pool: 'p' });
    const running = (): boolean => kernel.isolates().every((s) => s.state === 'running');
    await vi.waitUntil(
      () => running() && kernel.inspect().snapshot().bus.state === 'running',
      LONG,
    );
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const waits = (): number => timer.mock.calls.filter(([, ms]) => ms === initialMs).length;
    const inspector = kernel.inspect();
    for (const [i, id] of ['own', 'pooled'].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one crash at a time
      await inspector.kill(id);
      expect(waits()).toBe(i + 1);
    }
    kernel.debug.crashBus();
    await vi.waitUntil(() => crashes.length === 3, LONG);
    expect(crashes).toEqual(['own', 'pooled', 'bus']);
    expect(waits()).toBe(3);
  }, 40_000);
});
