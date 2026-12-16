// The module the Vite and Rsbuild remotes expose as `./Lazy.isolate`: it
// lazy-imports a chunk with imports of its own and one that imports CSS, the
// two cases where Vite's preload helper looks for the page's document. It
// shows what it got in a surface, and posts it on a BroadcastChannel, which a
// headless isolate can do too.
import { CHANNEL } from './lazy/channel';

export default {
  async start(ctx: { root?: Element }): Promise<void> {
    const [a, b, styled] = await Promise.all([
      import('./lazy/a'),
      import('./lazy/b'),
      import('./lazy/styled'),
    ]);
    const got = `${a.name}+${b.name}+${styled.name}`;
    if (ctx.root) {
      const el = document.createElement('span');
      el.setAttribute('class', 'lazy');
      el.textContent = got;
      ctx.root.append(el);
    }
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ visual: ctx.root !== undefined, got });
    channel.close();
  },
};
