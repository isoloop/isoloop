// A visual isolate that styles itself the way the hosting guide says: the
// stylesheet as a string from a `?inline` import, passed to `ctx.styles`.
import css from '../static.css?inline';
import { report, show } from '../report';

export default {
  async start(ctx: { root?: Element; styles(css: string): void }): Promise<void> {
    ctx.styles(css);
    await report('inline-css', () => {
      show(ctx.root, 'inline-css', 'static-css');
      return Promise.resolve('inline-css');
    });
  },
};
