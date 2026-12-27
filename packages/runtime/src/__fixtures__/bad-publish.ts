// Publishes a value that can't be copied to a worker between two valid ones,
// in one task (#738), then reports how each publish settled.
type Bus = { publish(topic: { name: string }, value: unknown): Promise<void> };

export default {
  start(ctx: { bus: Bus }): void {
    const told = (value: unknown): Promise<string> =>
      ctx.bus.publish({ name: 'told' }, value).then(
        () => 'ok',
        (e: unknown) => (e instanceof Error ? `${e.name} ${String(Reflect.get(e, 'code'))}` : 'no'),
      );
    void Promise.all([told(1), told({ f() {} }), told(2)]).then((settled) =>
      ctx.bus.publish({ name: 'settled' }, settled),
    );
  },
};
