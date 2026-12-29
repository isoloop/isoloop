// Test isolate for pools that fall asleep and are woken by a watched record.
// It watches `items.v1` (`config.keys`, default every key) and publishes
// `<id> <key>=<n>` on `notes.v1` for each value of each view. It stays awake
// until it gets `SLEEP` on `count.v1`, so a test decides when it sleeps, and
// takes `config.stopMs` to shut down (-1: forever). `config.read` changes what
// it reads: `subscribe` subscribes to `items.v1` instead; `none` reads neither;
// `answer` only answers requests on `page.v1`, in the group `g`, and doesn't
// stay awake. Typed structurally: host may not import @isoloop/runtime.
import { count, items, notes } from './contracts';
import { page } from './respond-contracts';

/** On `count.v1`: go to sleep. */
export const SLEEP = -1;

export type SleeperConfig = {
  keys?: string[] | undefined;
  read?: 'watch' | 'subscribe' | 'none' | 'answer';
  stopMs?: number;
};

type Rec = { key?: string; value: unknown };
type Ctx = {
  id: string;
  config: SleeperConfig;
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    subscribe(
      topic: unknown,
      fn: (r: Rec) => void | Promise<void>,
      opts: { from?: 'committed'; group?: string },
    ): () => void;
    watch(
      topic: unknown,
      onView: (view: ReadonlyMap<string | null, unknown>) => void,
      opts?: { keys?: readonly string[] },
    ): () => void;
    reply(record: Rec, value: unknown): Promise<void>;
  };
  keepAwake(): () => void;
  onShutdown(fn: () => Promise<void>): void;
};

const nOf = (v: unknown): number => Number(Reflect.get(Object(v), 'n'));

export default {
  start(ctx: Ctx): void {
    const { keys, read = 'watch', stopMs = 0 } = ctx.config;
    ctx.onShutdown(
      () =>
        new Promise((r) => {
          if (stopMs >= 0) setTimeout(r, stopMs);
        }),
    );
    if (read === 'answer') {
      ctx.bus.subscribe(page, (r) => ctx.bus.reply(r, { n: nOf(r.value), by: ctx.id }), {
        group: 'g',
      });
      return;
    }
    const say = (key: string | null | undefined, v: unknown): void =>
      void ctx.bus.publish(notes, `${ctx.id} ${key}=${nOf(v)}`);
    const release = ctx.keepAwake();
    ctx.bus.subscribe(
      count,
      (r) => {
        if (r.value === SLEEP) release();
      },
      { from: 'committed' },
    );
    if (read === 'watch') {
      ctx.bus.watch(
        items,
        (view) => {
          for (const [key, v] of view) say(key, v);
        },
        keys ? { keys } : undefined,
      );
    }
    if (read === 'subscribe')
      ctx.bus.subscribe(items, (r) => say(r.key, r.value), { from: 'committed' });
  },
};
