// Test isolate that does nothing, whose module finishes loading only once the
// test posts on the `isoloop-test-gate` channel: it stays in `loading` until then.
const gate = new BroadcastChannel('isoloop-test-gate');
await new Promise((open) => gate.addEventListener('message', open, { once: true }));
gate.close();

export default {
  start(): void {},
};
