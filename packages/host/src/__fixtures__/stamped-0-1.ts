// Test isolate (#467): built against Isoloop 0.1, whose `publish` took a
// record. Its `start` publishes at once, in that shape.
import { report } from './contracts';

type Ctx = {
  id: string;
  bus: { publish(topic: unknown, rec: { value: unknown; key?: string }): Promise<void> };
};

export default {
  requires: '0.1',
  start(ctx: Ctx): void {
    void ctx.bus.publish(report, { value: { id: ctx.id } });
  },
};
