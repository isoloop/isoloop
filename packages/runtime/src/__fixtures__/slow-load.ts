// Test pool member (#741): takes 300 ms to load. Its `start` publishes its config.
await new Promise((resolve) => setTimeout(resolve, 300));

type Ctx = {
  config: unknown;
  bus: { publish(topic: { name: string }, value: unknown): Promise<void> };
};

export default {
  start(ctx: Ctx): void {
    void ctx.bus.publish({ name: 'hello' }, ctx.config).catch(() => {});
  },
};
