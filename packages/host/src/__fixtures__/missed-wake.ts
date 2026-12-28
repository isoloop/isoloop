// Headless test isolate for wakes. It publishes `<id> <value>` on `notes.v1`
// for each record on `count.v1` and throws on `config.failOn`. With
// `config.awake` it doesn't sleep before the record it throws on. With
// `config.keep` it publishes its state to `items.v1`, a compacted memory topic,
// while it shuts down, and reads that topic back by a subscription or a watch.
// With `config.state` it publishes to `slow.v1`, whose schema takes 100 ms, as
// it shuts down, without waiting, or reads that topic and never commits. With
// `config.watch` it watches `items.v1`. `config.stopMs` is how long it takes to
// shut down.
// Typed structurally: host may not import @isoloop/runtime.
import { count, items, notes, slow } from './contracts';

type Ctx = {
  id: string;
  config: {
    failOn?: number;
    awake?: boolean;
    keep?: 'subscribe' | 'watch';
    state?: 'publish' | 'read';
    watch?: boolean;
    stopMs?: number;
  };
  bus: {
    publish(topic: unknown, value: unknown, opts?: { key: string }): Promise<void>;
    subscribe(
      topic: unknown,
      fn: (r: { value: unknown }) => void,
      opts: { from: 'committed'; autoCommit?: false },
    ): () => void;
    watch(topic: unknown, onView: () => void): () => void;
  };
  keepAwake(): () => void;
  onShutdown(fn: () => Promise<void>): void;
};

export default {
  start(ctx: Ctx): void {
    const { failOn, awake, keep, state, watch, stopMs } = ctx.config;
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
    if (watch) ctx.bus.watch(items, () => {});
    if (state === 'read')
      ctx.bus.subscribe(slow, () => {}, { from: 'committed', autoCommit: false });
    if (state === 'publish')
      ctx.onShutdown(async () => void ctx.bus.publish(slow, ctx.id, { key: ctx.id }));
    if (stopMs !== undefined) ctx.onShutdown(() => new Promise((r) => setTimeout(r, stopMs)));
    if (keep === undefined) return;
    if (keep === 'watch') ctx.bus.watch(items, () => {});
    else ctx.bus.subscribe(items, () => {}, { from: 'committed' });
    let n = 0;
    ctx.onShutdown(() => ctx.bus.publish(items, { n: ++n }, { key: ctx.id }));
  },
};
