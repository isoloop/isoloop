// The app's loader entry, as the tests' workers import it (ADR 0027, point 5):
// it provides the probe, so a remote that shares it gets this copy, and it
// keeps the warnings where an isolate can show them.
import * as probe from 'iso-fixture-probe';
import { defineMfLoader, type MfLoader } from '../loader';

Reflect.set(globalThis, Symbol.for('isoloop.test.probe'), probe.token);
const warnings: string[] = [];
Reflect.set(globalThis, Symbol.for('isoloop.test.warnings'), warnings);

const loader: MfLoader = defineMfLoader({
  shared: { 'iso-fixture-probe': { version: '1.0.0', import: () => Promise.resolve(probe) } },
  warn: (m) => warnings.push(m),
});

export default loader;
