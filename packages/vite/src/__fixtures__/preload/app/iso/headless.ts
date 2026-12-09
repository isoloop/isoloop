// A headless isolate with the same lazy imports: chunks with imports, and one with CSS.
import { report } from '../report';

export default {
  async start(): Promise<void> {
    await report('headless', async () => {
      const [{ sum }, { twice }, { label }] = await Promise.all([
        import('../lazy/sum'),
        import('../lazy/twice'),
        import('../lazy/styled'),
      ]);
      return `sum=${sum()}|twice=${twice()}|${label}`;
    });
  },
};
