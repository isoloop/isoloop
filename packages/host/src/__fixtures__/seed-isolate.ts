// Headless test isolate for the seeding tests, typed structurally: host may
// not import @isoloop/runtime. `config.mode`:
// - `listener`: says each record it gets on the new version;
// - `responder`: answers each request on it with the request's value;
// - `caller`: requests each number it gets on `seedGo`, and says the outcome.
// Each says `ready` once its subscribe is sent, on the same port.
import { seedGo, seedNew, seedOut } from './seed-topics';

type Rec = { offset: number; value: unknown };
type Ctx = {
  config: unknown;
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    subscribe(topic: unknown, fn: (r: Rec) => void | Promise<void>): () => void;
    request(topic: unknown, value: unknown, opts?: { timeoutMs?: number }): Promise<unknown>;
    reply(record: Rec, value: unknown): Promise<void>;
  };
};

export default {
  start(ctx: Ctx): void {
    const mode = String(Reflect.get(Object(ctx.config), 'mode'));
    const say = (what: string): void => void ctx.bus.publish(seedOut, `${mode} ${what}`);
    if (mode === 'listener') ctx.bus.subscribe(seedNew, (r) => say(`got ${String(r.value)}`));
    if (mode === 'responder') ctx.bus.subscribe(seedNew, (r) => ctx.bus.reply(r, r.value));
    if (mode === 'caller') {
      ctx.bus.subscribe(seedGo, (r) => {
        ctx.bus.request(seedNew, r.value, { timeoutMs: 5000 }).then(
          (reply) => say(`answered ${String(reply)}`),
          (e: unknown) => say(`failed ${String(Reflect.get(Object(e), 'code'))}`),
        );
      });
    }
    say('ready');
  },
};
