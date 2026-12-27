// Headless test isolate that publishes `<id> <value>` on `notes.v1` for each
// record on `count.v1`, and takes `config.stopMs` to shut down (-1: forever).
// With `config.awakeUntil` it doesn't sleep before it gets that value.
// Typed structurally: host may not import @isoloop/runtime.
import { count, notes } from './contracts';

type Ctx = {
  id: string;
  config: { stopMs: number; awakeUntil?: number };
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    subscribe(
      topic: unknown,
      fn: (r: { value: unknown }) => void,
      opts: { from: 'committed' },
    ): () => void;
  };
  keepAwake(): () => void;
  onShutdown(fn: () => Promise<void>): void;
};

export default {
  start(ctx: Ctx): void {
    const { stopMs, awakeUntil } = ctx.config;
    const release = awakeUntil === undefined ? undefined : ctx.keepAwake();
    ctx.bus.subscribe(
      count,
      (r) => {
        if (r.value === awakeUntil) release?.();
        void ctx.bus.publish(notes, `${ctx.id} ${String(r.value)}`);
      },
      { from: 'committed' },
    );
    ctx.onShutdown(
      () =>
        new Promise((r) => {
          if (stopMs >= 0) setTimeout(r, stopMs);
        }),
    );
  },
};
