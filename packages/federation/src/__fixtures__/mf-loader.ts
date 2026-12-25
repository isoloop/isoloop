// The app's loader entry, as the tests' workers import it (ADR 0027, point 5):
// it provides the probe, so a remote that shares it gets this copy, and it
// keeps its messages where an isolate can show them. `#probe=<version>` in its
// URL sets the version it gives the probe (default 1.0.0, the remotes' own),
// and `&sub=<version>` the one for the probe's subpath (default: the probe's).
// `none` provides nothing.
// `&gone` makes the loader's first import of the probe fail, as a network error
// does.
import * as probe from 'iso-fixture-probe';
import * as nover from 'iso-fixture-probe/nover';
import * as sub from 'iso-fixture-probe/sub';
import { defineMfLoader, type MfLoader } from '../loader';

Reflect.set(globalThis, Symbol.for('isoloop.test.probe'), probe.token);
Reflect.set(globalThis, Symbol.for('isoloop.test.probe-sub'), sub.subToken);
Reflect.set(globalThis, Symbol.for('isoloop.test.probe-nover'), nover.noverToken);
const warnings: string[] = [];
Reflect.set(globalThis, Symbol.for('isoloop.test.warnings'), warnings);
const hash = new URL(import.meta.url).hash;
const version = hash.match(/probe=([^&]+)/)?.[1] ?? '1.0.0';
const subVersion = hash.match(/sub=([^&]+)/)?.[1] ?? version;
let gone = hash.includes('gone');

const loader: MfLoader = defineMfLoader({
  shared: hash.includes('none')
    ? {}
    : {
        'iso-fixture-probe': {
          version,
          import: () => {
            if (!gone) return Promise.resolve(probe);
            gone = false;
            return Promise.reject(new Error("the loader's copy failed to load"));
          },
        },
        // Its package.json has no version, so the loader gives one no build records.
        'iso-fixture-probe/nover': { version: '9.9.9', import: () => Promise.resolve(nover) },
        'iso-fixture-probe/sub': { version: subVersion, import: () => Promise.resolve(sub) },
      },
  warn: (m) => warnings.push(m),
});

export default loader;
