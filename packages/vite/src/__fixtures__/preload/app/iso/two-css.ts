// A visual isolate that imports two stylesheets directly, as two components
// that each import their own CSS would. Under `vite dev` both are added in
// the same turn. Only the dev server tests spawn it, so the build leaves it out.
// oxlint-disable-next-line import/no-unassigned-import -- a stylesheet import is the case under test
import '../static.css';
// oxlint-disable-next-line import/no-unassigned-import -- a stylesheet import is the case under test
import '../lazy/styled.css';
import { report, show } from '../report';

export default {
  async start(ctx: { root?: Element }): Promise<void> {
    await report('two-css', () => {
      show(ctx.root, 'two-css', 'static-css');
      return Promise.resolve('two-css');
    });
  },
};
