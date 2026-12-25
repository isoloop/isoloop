// The module the `rsbuildVersion` remote exposes as `./Late.isolate`: it
// imports the shared probe only once it runs, as an isolate with a lazy panel
// does, and then shows which copy it got,
// or that it got none.
export default {
  async start(ctx: { root?: Element }): Promise<void> {
    await new Promise((done) => setTimeout(done, 20));
    const el = document.createElement('span');
    el.setAttribute('class', 'late');
    try {
      const { token } = await import('iso-fixture-probe');
      const loaders: unknown = Reflect.get(globalThis, Symbol.for('isoloop.test.probe'));
      el.textContent = token === loaders ? 'loader' : 'own';
    } catch {
      el.textContent = 'failed';
    }
    ctx.root?.append(el);
  },
};
