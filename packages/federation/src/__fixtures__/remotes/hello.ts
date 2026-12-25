// The module both real remotes expose as `./Hello.isolate`: an isolate that
// says which remote it came from, which copy of the shared probe it got (and
// that copy's own number, so two isolates can tell if they share one), and
// the loader's messages so far.
import { token } from 'iso-fixture-probe';
import { noverToken } from 'iso-fixture-probe/nover';
import { subToken } from 'iso-fixture-probe/sub';

/** The remote's name, defined by its build. */
declare const REMOTE_NAME: string;

const PROBE = Symbol.for('isoloop.test.probe');
const NOVER = Symbol.for('isoloop.test.probe-nover');
const SUB = Symbol.for('isoloop.test.probe-sub');
const RUNS = Symbol.for('isoloop.test.probe-runs');
const WARNINGS = Symbol.for('isoloop.test.warnings');

/** Which remote this is, and which copy of the shared probe and of its subpath it got. */
export function describe(): { remote: string; probe: string; sub: string; nover: string } {
  return {
    remote: REMOTE_NAME,
    probe: token === Reflect.get(globalThis, PROBE) ? 'loader' : 'own',
    sub: subToken === Reflect.get(globalThis, SUB) ? 'loader' : 'own',
    nover: noverToken === Reflect.get(globalThis, NOVER) ? 'loader' : 'own',
  };
}

function span(cls: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.setAttribute('class', cls);
  el.textContent = text;
  return el;
}

// The messages about the subpath apart from those about the probe itself.
const isSub = (m: string): boolean => m.includes('"iso-fixture-probe/sub"');
const isNover = (m: string): boolean => m.includes('"iso-fixture-probe/nover"');

export default {
  start(ctx: { root?: Element }): void {
    // The runtime starts it after its load returned, so the load's messages are in.
    const d = describe();
    const warnings: unknown = Reflect.get(globalThis, WARNINGS);
    const lines = Array.isArray(warnings) ? warnings.map(String) : [];
    ctx.root?.append(
      span('src', `${d.remote}|probe=${d.probe}`),
      span('copy', String(token.copy)),
      span('runs', String(Reflect.get(globalThis, RUNS))),
      span('warnings', lines.filter((m) => !isSub(m) && !isNover(m)).join('\n')),
      span('sub', `sub=${d.sub}`),
      span('sub-warnings', lines.filter(isSub).join('\n')),
      span('nover', `nover=${d.nover}`),
      span('nover-warnings', lines.filter(isNover).join('\n')),
    );
  },
};
