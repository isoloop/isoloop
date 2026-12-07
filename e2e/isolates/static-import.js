// An isolate with a static import, served from another origin (e2e/csp.spec.ts, #470).
import { label } from './static-dep.js';

export default {
  /** @param {{ root: Element | undefined }} ctx */
  start(ctx) {
    if (!ctx.root) return;
    const span = document.createElement('span');
    span.setAttribute('class', 'hello');
    span.textContent = label;
    ctx.root.append(span);
  },
};
