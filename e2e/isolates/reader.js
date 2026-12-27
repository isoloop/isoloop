// Subscribes, publishes and answers when a test tells it to, for the
// bus-restart suite. What it's told, and what it says it got, goes over a
// BroadcastChannel, which works while no bus runs.

/**
 * @typedef {{ id: string; config: { subscribe?: Record<string, string> } | undefined; bus: {
 *   publish(t: { name: string }, value: unknown): Promise<void>;
 *   subscribe(t: { name: string }, fn: (r: { value: unknown }) => void, o: { from: string; onReset: () => void }): () => void;
 * } }} Ctx
 * @typedef {{ to: string; subscribe?: Record<string, string>; busyMs?: number; publish?: string; values?: unknown[] }} Command
 */

export default {
  /** @param {Ctx} ctx */
  async start(ctx) {
    const channel = new BroadcastChannel('reader');
    /** @param {Record<string, string>} topics each topic's `from` */
    const subscribe = (topics) => {
      for (const [name, from] of Object.entries(topics))
        ctx.bus.subscribe(
          { name },
          (r) => channel.postMessage({ id: ctx.id, topic: name, got: r.value }),
          {
            from,
            onReset: () => channel.postMessage({ id: ctx.id, topic: name, got: 'reset' }),
          },
        );
    };
    /** Resolves once the bus has handled every message sent before: a port keeps their order. */
    const settled = () => ctx.bus.publish({ name: 'headless.v1' }, {});
    channel.addEventListener('message', (/** @type {MessageEvent<Command>} */ e) => {
      const { to, subscribe: topics, busyMs = 0, publish: name, values = [] } = e.data;
      if (to !== ctx.id) return;
      if (topics) subscribe(topics);
      for (const until = Date.now() + busyMs; Date.now() < until;);
      if (name !== undefined) for (const v of values) void ctx.bus.publish({ name }, v);
      const done = () => channel.postMessage({ id: ctx.id, topic: '', got: 'done' });
      if (topics) void settled().then(done);
      else done();
    });
    subscribe(ctx.config?.subscribe ?? {});
    await settled();
    channel.postMessage({ id: ctx.id, topic: '', got: 'up' });
  },
};
