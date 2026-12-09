// A visual isolate with a lazy import whose chunk has CSS.
import { report, show } from '../report';

export default {
  async start(ctx: { root?: Element }): Promise<void> {
    await report('styled', async () => {
      const { label } = await import('../lazy/styled');
      show(ctx.root, label);
      return label;
    });
  },
};
