// The module both real remotes expose as `./Hello.isolate`: an isolate that
// says which remote it came from and which copy of the shared probe it got.
import { token } from 'iso-fixture-probe';

/** The remote's name, defined by its build. */
declare const REMOTE_NAME: string;

const PROBE = Symbol.for('isoloop.test.probe');

/** Which remote this is, and whether it got the loader's copy of the probe. */
export function describe(): { remote: string; probe: string } {
  return {
    remote: REMOTE_NAME,
    probe: token === Reflect.get(globalThis, PROBE) ? 'loader' : 'own',
  };
}

export default {
  start(ctx: { root?: Element }): void {
    const d = describe();
    const out = document.createElement('span');
    out.setAttribute('class', 'src');
    out.textContent = `${d.remote}|probe=${d.probe}`;
    ctx.root?.append(out);
  },
};
