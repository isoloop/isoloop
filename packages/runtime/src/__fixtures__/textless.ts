// Throws, or reports, a value that `String()` throws on: an object with no
// prototype, or with `?what=proxy` a revoked `Proxy`, on which `instanceof`
// throws too. `?at=` says where. It's also a scheme's loader (`at=load`).
type Ctx = {
  bus: { subscribe(topic: unknown, fn: () => void): () => void };
  reportError(error: unknown, o?: { fatal?: boolean }): void;
};

const params = new URL(import.meta.url).searchParams;
const at = params.get('at');

const thrownValue = (): unknown => {
  if (params.get('what') !== 'proxy') return Object.create(null);
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};
const thrown = thrownValue();

if (at === 'module') throw thrown;

const isolate = {
  start(ctx: Ctx): void {
    if (at === 'report') ctx.reportError(thrown, { fatal: false });
    else if (at === 'handler')
      ctx.bus.subscribe({ name: 't.v1' }, () => {
        throw thrown;
      });
    else throw thrown;
  },
  load(): never {
    throw thrown;
  },
};

/** With `at=export`, looking at the default export throws. */
const unreadable = new Proxy(isolate, {
  has() {
    throw thrown;
  },
});

const main: typeof isolate = at === 'export' ? unreadable : isolate;
export default main;
