// A visual isolate that imports CSS directly. The build emits the stylesheet,
// but nothing in a worker can add it to the page, so it gives no styles.
// oxlint-disable-next-line import/no-unassigned-import -- a stylesheet import is the case under test
import '../static.css';
import { report, show } from '../report';

export default {
  async start(ctx: { root?: Element }): Promise<void> {
    await report('static-css', () => {
      show(ctx.root, 'static-css', 'static-css');
      return Promise.resolve('static-css');
    });
  },
};
