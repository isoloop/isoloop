// The module the `Outer` remotes expose as `./Outer.isolate`: the same isolate
// as `hello.ts`, after loading a remote of its own, `inner`, which imports the
// probe too.
// @ts-expect-error a remote from the build's own `remotes`, which has no types
import * as inner from 'inner/Hello.isolate';
import hello, { describe } from './hello';

export { describe };
export const innerDescribe: unknown = Reflect.get(inner, 'describe');
export default hello;
