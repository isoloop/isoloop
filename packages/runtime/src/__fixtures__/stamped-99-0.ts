// Test isolate (#750): stamped as if built against a version far newer than
// this one. Its `start` must not run, so it throws to be noticed.
export default {
  requires: '99.0',
  start(): void {
    throw new Error('a 99.0 isolate was started');
  },
};
