// Test isolate for the burst rule (ADR 0023, point 22): watches key `k` of
// notes.v1 with no subscription beside it, so its port only watches, and
// reports how many views it got on report.v1.
import { notes, report } from './contracts';

type Ctx = {
  id: string;
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    watch(
      topic: unknown,
      onView: (view: ReadonlyMap<string | null, unknown>) => void,
      opts?: { keys?: (string | null)[] },
    ): () => void;
  };
};

export default {
  start(ctx: Ctx): void {
    let views = 0;
    ctx.bus.watch(
      notes,
      (view) => {
        views++;
        void ctx.bus.publish(report, {
          id: ctx.id,
          resets: {},
          ports: 0,
          seen: views,
          offsets: {},
          gaps: 0,
          last: view.get('k'),
        });
      },
      { keys: ['k'] },
    );
  },
};
