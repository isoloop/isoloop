// Test isolate (#750): its `start` throws, so a test notices when it runs.
export default {
  start(): void {
    throw new Error('started');
  },
};
