// A visual isolate with a lazy import whose chunk has imports of its own.
import { report, show } from '../report';

export default {
  async start(ctx: { root?: Element }): Promise<void> {
    await report('imports', async () => {
      const { sum } = await import('../lazy/sum');
      const text = `sum=${sum()}`;
      show(ctx.root, text);
      return text;
    });
  },
};
