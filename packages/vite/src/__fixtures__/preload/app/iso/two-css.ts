// A visual isolate whose static imports bring in two stylesheets: one it
// imports itself, and one through a module that imports its own, as two
// components that each import their CSS would. Under `vite dev` both are
// added in the same turn. Only the dev server tests spawn it, so the build
// leaves it out.
// oxlint-disable-next-line import/no-unassigned-import -- a stylesheet import is the case under test
import '../static.css';
import { report, show } from '../report';
import { part } from './two-css-part';

export default {
  async start(ctx: { root?: Element }): Promise<void> {
    await report('two-css', () => {
      show(ctx.root, `two-css ${part}`, 'static-css');
      return Promise.resolve('two-css');
    });
  },
};
