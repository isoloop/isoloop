// The module the `Outer` remotes and `viteOpens` expose as `./Opens.isolate`: it
// loads another remote only when asked, as an isolate with a lazy panel does.
import hello from './hello';

export const open = (): Promise<unknown> =>
  // @ts-expect-error a remote from the build's own `remotes`, which has no types
  import('inner/Hello.isolate');
export default hello;
