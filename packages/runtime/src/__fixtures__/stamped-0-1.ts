// Test isolate (#467): stamped as if built against Isoloop 0.1, below the
// floor. Its `start` must not run, so it throws to be noticed.
export default {
  requires: '0.1',
  start(): void {
    throw new Error('a 0.1 isolate was started');
  },
};
