// The module both real remotes expose as `./Hello.isolate`: an isolate that
// says which remote it came from, which copy of the shared probe it got, and
// the loader's messages so far.
import { token } from 'iso-fixture-probe';

/** The remote's name, defined by its build. */
declare const REMOTE_NAME: string;

const PROBE = Symbol.for('isoloop.test.probe');
const WARNINGS = Symbol.for('isoloop.test.warnings');

/** Which remote this is, and whether it got the loader's copy of the probe. */
export function describe(): { remote: string; probe: string } {
  return {
    remote: REMOTE_NAME,
    probe: token === Reflect.get(globalThis, PROBE) ? 'loader' : 'own',
  };
}

export default {
  start(ctx: { root?: Element }): void {
    // The runtime starts it after its load returned, so the load's messages are in.
    const d = describe();
    const warnings: unknown = Reflect.get(globalThis, WARNINGS);
    const out = document.createElement('span');
    out.setAttribute('class', 'src');
    out.textContent = `${d.remote}|probe=${d.probe}`;
    const said = document.createElement('span');
    said.setAttribute('class', 'warnings');
    said.textContent = Array.isArray(warnings) ? warnings.join('\n') : '';
    ctx.root?.append(out, said);
  },
};
