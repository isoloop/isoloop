// A visual isolate with a lazy import whose chunk has CSS. The worker can't
// load that CSS, so the isolate passes the same stylesheet to `ctx.styles`,
// as the hosting guide says, from a `?inline` import.
import css from '../lazy/styled.css?inline';
import { report, show } from '../report';

export default {
  async start(ctx: { root?: Element; styles(css: string): void }): Promise<void> {
    ctx.styles(css);
    await report('styled', async () => {
      const { label } = await import('../lazy/styled');
      show(ctx.root, label, 'lazy-styled');
      return label;
    });
  },
};
