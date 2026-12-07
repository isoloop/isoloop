// The app's loader entry, as the tests' workers import it (ADR 0027, point 5):
// it provides the probe, so a remote that shares it gets this copy, and it
// keeps its messages where an isolate can show them. `#probe=<version>` in its
// URL sets the version it gives the probe (default 1.0.0, the remotes' own).
import * as probe from 'iso-fixture-probe';
import { defineMfLoader, type MfLoader } from '../loader';

Reflect.set(globalThis, Symbol.for('isoloop.test.probe'), probe.token);
const warnings: string[] = [];
Reflect.set(globalThis, Symbol.for('isoloop.test.warnings'), warnings);
const version = new URL(import.meta.url).hash.match(/^#probe=(.+)$/)?.[1] ?? '1.0.0';

const loader: MfLoader = defineMfLoader({
  shared: { 'iso-fixture-probe': { version, import: () => Promise.resolve(probe) } },
  warn: (m) => warnings.push(m),
});

export default loader;
