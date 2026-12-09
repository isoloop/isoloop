// The module the Rsbuild remote exposes as `./Inline.isolate`: it imports CSS
// as a string and passes it to `ctx.styles`, as the guide says to.
import css from './lazy/static.css?inline';

export default {
  start(ctx: { root?: Element; styles(css: string): void }): void {
    ctx.styles(css);
    const el = document.createElement('span');
    el.setAttribute('class', 'static');
    el.textContent = 'inline';
    ctx.root?.append(el);
  },
};
