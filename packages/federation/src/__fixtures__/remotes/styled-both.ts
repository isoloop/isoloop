// The module the Rsbuild remote exposes as `./Styled.isolate`: it imports CSS
// statically, and lazy-imports a chunk that imports other CSS. It shows what
// it got in a surface, and posts it on a BroadcastChannel, which a headless
// isolate can do too.
// oxlint-disable-next-line import/no-unassigned-import -- the CSS is the case under test
import './lazy/static.css';
import { CHANNEL } from './lazy/channel';

export default {
  async start(ctx: { root?: Element }): Promise<void> {
    const { name } = await import('./lazy/styled');
    if (ctx.root) {
      for (const cls of ['static', 'lazy']) {
        const el = document.createElement('span');
        el.setAttribute('class', cls);
        el.textContent = name;
        ctx.root.append(el);
      }
    }
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ visual: ctx.root !== undefined, got: name });
    channel.close();
  },
};
