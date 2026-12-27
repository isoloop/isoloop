// Headless test isolate that publishes `config.n` on `told` while it stops:
// after `config.stopMs`, and then takes `config.stopMs` more to finish, so
// that the record has reached the host well before the isolate is gone. Typed
// structurally: host may not import @isoloop/runtime.
import { out, told } from './respond-contracts';

type Ctx = {
  config: { stopMs: number; n: number };
  bus: { publish(topic: unknown, value: unknown): Promise<void> };
  onShutdown(fn: () => Promise<void>): void;
};

export default {
  start(ctx: Ctx): void {
    const { stopMs, n } = ctx.config;
    const wait = () => new Promise((r) => setTimeout(r, stopMs));
    ctx.onShutdown(async () => {
      await wait();
      await ctx.bus.publish(told, n);
      await wait();
    });
    void ctx.bus.publish(out, { n, ok: false, code: 'ready' });
  },
};
