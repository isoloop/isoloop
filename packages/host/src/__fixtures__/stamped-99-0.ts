// Test isolate (#750): built against a version far newer than this host. Its
// `start` says so on a `BroadcastChannel`, which the host can't cut off as it
// ends the worker, and publishes at once.
import { report } from './contracts';

type Ctx = {
  id: string;
  bus: { publish(topic: unknown, value: unknown): Promise<void> };
};

export default {
  requires: '99.0',
  start(ctx: Ctx): void {
    new BroadcastChannel('isoloop-test-started').postMessage(ctx.id);
    void ctx.bus.publish(report, { id: ctx.id });
  },
};
