// One object per copy of this module: a remote that got the loader's copy
// sees the same `token` as the loader.
export const token = { copy: Math.random() };

// How many copies ran in this worker, used or not.
const RUNS = Symbol.for('isoloop.test.probe-runs');
Reflect.set(globalThis, RUNS, Number(Reflect.get(globalThis, RUNS) ?? 0) + 1);
