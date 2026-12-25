// The module the `rsbuildVersion` remote exposes as `./Late.isolate`: it
// imports the shared probe only once it runs, as an isolate with a lazy panel
// does, and then shows which copy it got.
export default {
  async start(ctx: { root?: Element }): Promise<void> {
    await new Promise((done) => setTimeout(done, 20));
    const { token } = await import('iso-fixture-probe');
    const el = document.createElement('span');
    el.setAttribute('class', 'late');
    const loaders: unknown = Reflect.get(globalThis, Symbol.for('isoloop.test.probe'));
    el.textContent = token === loaders ? 'loader' : 'own';
    ctx.root?.append(el);
  },
};
