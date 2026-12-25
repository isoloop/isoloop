// A container written by hand that brings its own version of the probe and
// takes the loader's copy while its module loads, without a federation runtime
// that records it as a user, as a container of another make could.
type Shared = { get: () => Promise<() => unknown> | (() => unknown) };
type Scope = Record<string, Record<string, Shared>>;

const PKG = 'iso-fixture-probe';
let scope: Scope = {};

export function init(shareScope: Scope): void {
  scope = shareScope;
  const own: Shared & Record<string, unknown> = {
    get: () => () => ({}),
    version: '0.1.0',
    from: `plain-${Math.random()}`,
    scope: ['default'],
    useIn: [],
    deps: [],
    shareConfig: { singleton: true, requiredVersion: false },
    strategy: 'version-first',
  };
  (shareScope[PKG] ??= {})['0.1.0'] = own;
}

export async function get(): Promise<() => unknown> {
  const loaders = Object.entries(scope[PKG] ?? {}).find(([version]) => version !== '0.1.0')?.[1];
  await loaders?.get();
  return () => ({
    default: {
      start(ctx: { root?: Element }): void {
        const said: unknown = Reflect.get(globalThis, Symbol.for('isoloop.test.warnings'));
        const el = document.createElement('span');
        el.setAttribute('class', 'warnings');
        el.textContent = Array.isArray(said) ? said.join('\n') : '';
        ctx.root?.append(el);
      },
    },
  });
}
