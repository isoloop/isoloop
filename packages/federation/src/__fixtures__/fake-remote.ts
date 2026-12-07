// A Module Federation container written by hand, for the conformance suite
// (ADR 0027, point 9): an ES module with `init(shareScope)` and `get(expose)`,
// as a real remote's ESM entry is. It counts its inits in this realm, takes
// the probe from the share scope, and brings a shared module of its own
// (`fake-only`) that no loader provides.
type Shared = { get: () => Promise<() => unknown> | (() => unknown) };
type Scope = Record<string, Record<string, Shared>>;

const INITS = Symbol.for('isoloop.test.fake-inits');
const PROBE = Symbol.for('isoloop.test.probe');
let scope: Scope | undefined;

export function init(shareScope: Scope): void {
  const n: unknown = Reflect.get(globalThis, INITS);
  Reflect.set(globalThis, INITS, (typeof n === 'number' ? n : 0) + 1);
  scope = shareScope;
  const own: Shared & Record<string, unknown> = {
    get: () => () => ({ fakeOnly: true }),
    version: '1.0.0',
    // Each copy of this module registers its own, as each remote would.
    from: `fake-${Math.random()}`,
    scope: ['default'],
    useIn: [],
    deps: [],
    shareConfig: { singleton: true, requiredVersion: false },
    strategy: 'version-first',
  };
  (shareScope['fake-only'] ??= {})['1.0.0'] = own;
}

/** The probe from the share scope, if a loader provided one. */
async function probe(): Promise<unknown> {
  const versions = scope?.['iso-fixture-probe'];
  const shared = versions ? Object.values(versions)[0] : undefined;
  if (!shared) return undefined;
  const factory = await shared.get();
  return factory();
}

async function describe(): Promise<{ remote: string; probe: string; inits: number }> {
  const p = await probe();
  const token: unknown = typeof p === 'object' && p !== null ? Reflect.get(p, 'token') : undefined;
  const inits: unknown = Reflect.get(globalThis, INITS);
  return {
    remote: 'fake',
    probe: token !== undefined && token === Reflect.get(globalThis, PROBE) ? 'loader' : 'own',
    inits: typeof inits === 'number' ? inits : 0,
  };
}

type Ctx = { root?: Element };

const hello = {
  describe,
  default: {
    async start(ctx: Ctx): Promise<void> {
      const d = await describe();
      const out = document.createElement('span');
      out.setAttribute('class', 'src');
      out.textContent = `${d.remote}|probe=${d.probe}|inits=${d.inits}`;
      ctx.root?.append(out);
    },
  },
};

export function get(expose: string): () => Promise<unknown> {
  if (expose === './Hello.isolate') return () => Promise.resolve(hello);
  throw new Error(`fake remote: no expose ${expose}`);
}
