// Headless test isolate for wakes. It publishes `<id> <value>` on `notes.v1`
// for each record on `count.v1` and throws on `config.failOn`. With
// `config.awake` it doesn't sleep before the record it throws on. With
// `config.keep` it publishes its state to `items.v1`, a compacted memory topic,
// while it shuts down, and reads that topic back by a subscription or a watch.
// Typed structurally: host may not import @isoloop/runtime.
import { count, items, notes } from './contracts';

type Ctx = {
  id: string;
  config: { failOn?: number; awake?: boolean; keep?: 'subscribe' | 'watch' };
  bus: {
    publish(topic: unknown, value: unknown, opts?: { key: string }): Promise<void>;
    subscribe(
      topic: unknown,
      fn: (r: { value: unknown }) => void,
      opts: { from: 'committed' },
    ): () => void;
    watch(topic: unknown, onView: () => void): () => void;
  };
  keepAwake(): () => void;
  onShutdown(fn: () => Promise<void>): void;
};

export default {
  start(ctx: Ctx): void {
    const { failOn, awake, keep } = ctx.config;
    const release = awake ? ctx.keepAwake() : undefined;
    ctx.bus.subscribe(
      count,
      (r) => {
        if (r.value === failOn) release?.();
        void ctx.bus.publish(notes, `${ctx.id} ${String(r.value)}`);
        if (r.value === failOn) throw new Error('failed on purpose');
      },
      { from: 'committed' },
    );
    if (keep === undefined) return;
    if (keep === 'watch') ctx.bus.watch(items, () => {});
    else ctx.bus.subscribe(items, () => {}, { from: 'committed' });
    let n = 0;
    ctx.onShutdown(() => ctx.bus.publish(items, { n: ++n }, { key: ctx.id }));
  },
};
