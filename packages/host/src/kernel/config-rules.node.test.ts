import { describe, expect, it } from 'vitest';
import { DEFAULT_SUPERVISOR_CONFIG, type SupervisorConfig } from '../supervisor/machine';
import { configProblem, manifestProblem, supervisorConfig } from './config-rules';
import type { IsolateManifest, KernelConfig } from './kernel-types';

/** A value the types refuse, as plain JS could pass it. */
const untyped = (value: unknown): never =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- malformed on purpose
  value as never;

/** One fault, what it adds to a sound value, and what's said about it. */
type Fault<T> = { name: string; add: Partial<T>; code: string; message: string };

/** Each fault with the next one, which it has to win over. */
const pairs = <T>(faults: Fault<T>[]): [string, Fault<T>, Fault<T>][] =>
  faults.slice(1).map((next, i) => {
    const first = faults[i] ?? next;
    return [`${first.name}, before ${next.name}`, first, next];
  });

/** The two checks that are handed in: each refuses the value `'bad'`, and notes that it ran. */
function checkConfig(config: KernelConfig): {
  found: ReturnType<typeof configProblem>;
  ran: string[];
} {
  const ran: string[] = [];
  const refuseBad = (what: string) => (value: unknown) => {
    ran.push(what);
    return value === 'bad' ? `${what} is bad` : undefined;
  };
  const found = configProblem(config, {
    commitInterval: refuseBad('commitIntervalMs'),
    sources: refuseBad('sources'),
  });
  return { found, ran };
}

describe('configProblem', () => {
  const contracts = { url: '/contracts.js', list: untyped({ topics: [] }) };
  const isolateBootstrap = '/bootstrap.js';
  const sound: KernelConfig = { workers: { isolateBootstrap } };

  // In the order they're checked.
  const faults: Fault<KernelConfig>[] = [
    {
      name: 'contracts without a bus worker',
      add: { contracts },
      code: 'invalid_config',
      message: '`contracts` and `workers.bus` go together: the bus worker needs both',
    },
    {
      name: 'commitIntervalMs',
      add: { bus: { commitIntervalMs: untyped('bad') } },
      code: 'invalid_config',
      message: 'commitIntervalMs is bad',
    },
    {
      name: 'delivery',
      add: { bus: { delivery: { max: 0 } } },
      code: 'invalid_config',
      message: 'bus.delivery.max must be an integer from 1 to 1000, got 0',
    },
    {
      name: 'sources',
      add: { sources: untyped('bad') },
      code: 'invalid_config',
      message: 'sources is bad',
    },
    {
      name: 'healthyAfterMs',
      add: { supervisor: { healthyAfterMs: 0 } },
      code: 'invalid_config',
      message: 'supervisor.healthyAfterMs must be a positive integer, got 0',
    },
  ];
  const withFaults = (a: Fault<KernelConfig>, b?: Fault<KernelConfig>): KernelConfig => ({
    ...sound,
    ...a.add,
    ...b?.add,
    bus: { ...a.add.bus, ...b?.add.bus },
  });

  it.each(faults.map((f) => [f.name, f] as const))('refuses %s', (_name, fault) => {
    const { code, message } = fault;
    expect(checkConfig(withFaults(fault)).found).toEqual({ code, message });
  });

  it.each(pairs(faults))('refuses %s', (_name, first, next) => {
    const { code, message } = first;
    expect(checkConfig(withFaults(first, next)).found).toEqual({ code, message });
  });

  it('refuses a bus worker without contracts', () => {
    expect(checkConfig({ workers: { isolateBootstrap, bus: '/bus.js' } }).found).toEqual({
      code: 'invalid_config',
      message: '`contracts` and `workers.bus` go together: the bus worker needs both',
    });
  });

  it.each([-1, 2.5, Number.NaN, Infinity, '5', null])('refuses healthyAfterMs %j', (ms) => {
    expect(checkConfig({ ...sound, supervisor: { healthyAfterMs: untyped(ms) } }).found).toEqual({
      code: 'invalid_config',
      message: `supervisor.healthyAfterMs must be a positive integer, got ${String(ms)}`,
    });
  });

  it('checks a setting only when it is there, and each once', () => {
    expect(checkConfig(sound)).toEqual({ found: undefined, ran: [] });
    const full: KernelConfig = {
      contracts,
      workers: { isolateBootstrap, bus: '/bus.js' },
      bus: { commitIntervalMs: 0, delivery: { windowMs: 0, max: 1 } },
      sources: {},
      supervisor: { healthyAfterMs: 1 },
    };
    expect(checkConfig(full)).toEqual({ found: undefined, ran: ['commitIntervalMs', 'sources'] });
  });
});

describe('supervisorConfig', () => {
  const workers = { isolateBootstrap: '/bootstrap.js' };
  const defaults: SupervisorConfig = {
    ...DEFAULT_SUPERVISOR_CONFIG,
    backoff: { initialMs: 250, factor: 2, maxMs: 4000 },
  };

  it('is the defaults when nothing is set', () => {
    expect(supervisorConfig({ workers })).toEqual(defaults);
    expect(supervisorConfig({ workers, supervisor: {}, heartbeat: {} })).toEqual(defaults);
  });

  it.each<[string, Omit<KernelConfig, 'workers'>, Partial<SupervisorConfig>]>([
    ['strategy', { supervisor: { strategy: 'never' } }, { strategy: 'never' }],
    ['maxRestarts', { supervisor: { maxRestarts: 0 } }, { maxRestarts: 0 }],
    ['withinMs', { supervisor: { withinMs: 11 } }, { withinMs: 11 }],
    ['healthyAfterMs', { supervisor: { healthyAfterMs: 12 } }, { healthyAfterMs: 12 }],
    [
      'backoff.initialMs',
      { supervisor: { backoff: { initialMs: 13 } } },
      { backoff: { initialMs: 13, factor: 2, maxMs: 4000 } },
    ],
    [
      'backoff.factor',
      { supervisor: { backoff: { factor: 14 } } },
      { backoff: { initialMs: 250, factor: 14, maxMs: 4000 } },
    ],
    [
      'backoff.maxMs',
      { supervisor: { backoff: { maxMs: 15 } } },
      { backoff: { initialMs: 250, factor: 2, maxMs: 15 } },
    ],
    ['blockedAfterMs', { heartbeat: { blockedAfterMs: 16 } }, { blockedAfterMs: 16 }],
    ['killAfterMs', { heartbeat: { killAfterMs: 17 } }, { killAfterMs: 17 }],
    ['readyTimeoutMs', { heartbeat: { readyTimeoutMs: 18 } }, { readyTimeoutMs: 18 }],
    // The workers' own interval: the supervisor doesn't have it.
    ['everyMs', { heartbeat: { everyMs: 19 } }, {}],
  ])('takes %s, and leaves the rest at the defaults', (_name, set, want) => {
    expect(supervisorConfig({ workers, ...set })).toEqual({ ...defaults, ...want });
  });
});

describe('manifestProblem', () => {
  const sound: IsolateManifest = { id: 'A', src: '/a.js' };
  const grants = { publish: [], subscribe: [], inspect: true };

  const check = (add: Partial<IsolateManifest>, reservedOk = false) =>
    manifestProblem(
      { ...sound, ...add },
      {
        reservedOk,
        reservedIds: 'kernel:',
        kindOf: (src) =>
          src.startsWith('nope:') ? { kind: 'unknown', scheme: 'nope' } : { kind: 'url' },
      },
    );

  // In the order they're checked.
  const faults: Fault<IsolateManifest>[] = [
    {
      name: 'an empty src',
      add: { src: '' },
      code: 'invalid_manifest',
      message: 'A manifest needs a non-empty `id` and `src`',
    },
    {
      name: 'an unknown scheme',
      add: { src: 'nope:x' },
      code: 'invalid_manifest',
      message:
        '"A": `src` names the scheme "nope", which isn\'t in KernelConfig.sources and isn\'t a URL scheme',
    },
    {
      name: 'a reserved id',
      add: { id: 'kernel:1' },
      code: 'invalid_manifest',
      message: '"kernel:1": ids starting with kernel: belong to the kernel',
    },
    {
      name: 'an empty pool',
      add: { pool: '' },
      code: 'invalid_manifest',
      message: '"A": `pool` must be a non-empty string',
    },
    {
      name: 'a reserved pool',
      add: { pool: 'balancer-1' },
      code: 'reserved_pool',
      message: '"A": pool names starting balancer- belong to @isoloop/balancer',
    },
    {
      name: '`inspect` in a pool',
      add: { pool: 'p', grants },
      code: 'invalid_config',
      message:
        '"A": an isolate holding `inspect` can\'t be pooled: a pool merges its members\' grants (ADR 0020, decision 6)',
    },
    {
      name: 'an unknown suspend',
      add: { suspend: untyped('sometimes') },
      code: 'invalid_manifest',
      message: '"A": unknown `suspend` value',
    },
  ];

  it.each(faults.map((f) => [f.name, f] as const))('refuses %s', (_name, fault) => {
    const { code, message } = fault;
    expect(check(fault.add)).toEqual({ code, message });
  });

  it.each(pairs(faults))('refuses %s', (_name, first, next) => {
    // Where both set a field, it's the first one's. The message names the id, which either may set.
    const { id = 'A' } = { ...next.add, ...first.add };
    const message = first.message.replace('"A"', `"${id}"`);
    expect(check({ ...next.add, ...first.add })).toEqual({ code: first.code, message });
  });

  it.each<[string, Partial<IsolateManifest>]>([
    ['an empty id', { id: '' }],
    ['an id that is no string', { id: untyped(1) }],
    ['a src that is no string', { src: untyped(null) }],
  ])('refuses %s', (_name, add) => {
    expect(check(add)).toMatchObject({ message: 'A manifest needs a non-empty `id` and `src`' });
  });

  it('refuses a pool that is no string', () => {
    expect(check({ pool: untyped(1) })?.message).toBe('"A": `pool` must be a non-empty string');
  });

  it('takes a reserved pool from a claimed spawn, which gets every other check', () => {
    expect(check({ pool: 'balancer-1' }, true)).toBeUndefined();
    expect(check({ pool: 'balancer-1', grants }, true)?.code).toBe('invalid_config');
    expect(check({ pool: 'balancer-1', suspend: untyped('x') }, true)?.code).toBe(
      'invalid_manifest',
    );
    expect(check({ pool: '' }, true)?.code).toBe('invalid_manifest');
  });

  it.each([
    null,
    5,
    {},
    { whenIdle: {} },
    { whenIdle: { afterMs: 0 } },
    { whenIdle: { afterMs: '5' } },
  ])('refuses suspend %j', (suspend) => {
    expect(check({ suspend: untyped(suspend) })?.message).toBe('"A": unknown `suspend` value');
  });

  it.each<[string, Partial<IsolateManifest>]>([
    ['nothing more', {}],
    ['a surface', { surface: untyped({}) }],
    ['a pool', { pool: 'balancer' }],
    ['`inspect` on its own worker', { grants }],
    // Only `true` holds the grant, here and where the port is opened.
    [
      'an `inspect` that isn’t `true` in a pool',
      { pool: 'p', grants: untyped({ ...grants, inspect: 1 }) },
    ],
    ["suspend 'never'", { suspend: 'never' }],
    ["suspend 'when-idle'", { suspend: 'when-idle' }],
    ['suspend after a time', { suspend: { whenIdle: { afterMs: 0.5 } } }],
  ])('takes a manifest with %s', (_name, add) => {
    expect(check(add)).toBeUndefined();
  });
});
