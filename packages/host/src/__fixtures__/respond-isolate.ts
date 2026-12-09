// Headless test isolate on the real runtime and BusClient, for the
// `kernel.respond` tests. Typed structurally: host may not import
// @isoloop/runtime. `config.mode`:
// - `caller`: for each record on `go`, requests a page on `page` (or on
//   `saved` with `config.topic: 'saved'`) and publishes the outcome on `out`;
// - `responder`: answers each request on `page` with `{ n, by: <its id> }`.
import { go, out, page, saved, type Outcome } from './respond-contracts';

type Rec = { offset: number; value: unknown };
type Ctx = {
  id: string;
  config: unknown;
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    subscribe(topic: unknown, fn: (r: Rec) => void | Promise<void>): () => void;
    request(topic: unknown, value: unknown, opts?: { timeoutMs?: number }): Promise<unknown>;
    reply(record: Rec, value: unknown): Promise<void>;
  };
};

const field = (config: unknown, name: string): unknown =>
  typeof config === 'object' && config !== null ? Reflect.get(config, name) : undefined;

export default {
  start(ctx: Ctx): void {
    const mode = field(ctx.config, 'mode');
    if (mode === 'caller') {
      const topic = field(ctx.config, 'topic') === 'saved' ? saved : page;
      ctx.bus.subscribe(go, (r) => {
        const n = Number(r.value);
        void ctx.bus.request(topic, { n }, { timeoutMs: 10_000 }).then(
          (reply) => ctx.bus.publish(out, { n, ok: true, reply } as Outcome),
          (e: unknown) => {
            const code =
              typeof e === 'object' && e !== null ? String(Reflect.get(e, 'code')) : String(e);
            return ctx.bus.publish(out, { n, ok: false, code } satisfies Outcome);
          },
        );
      });
      return;
    }
    if (mode === 'responder') {
      ctx.bus.subscribe(page, (r) => {
        const n = Number(Reflect.get(Object(r.value), 'n'));
        return ctx.bus.reply(r, { n, by: ctx.id });
      });
    }
  },
};
