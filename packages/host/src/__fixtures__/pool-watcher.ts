// A pool member that watches `items.v1` and reports each view (ADR 0023,
// points 35 to 44). Typed structurally: host may not import @isoloop/runtime.
// Config: `keys` to watch (default every key), `slow` (its `onView` never
// settles after the first view), `mutate` (tries to change a value it got),
// `mutateMap` (tries to change an object a value's `Map` holds).
import { items, report } from './contracts';

type Ctx = {
  id: string;
  config: unknown;
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    watch(
      topic: unknown,
      onView: (view: ReadonlyMap<string | null, unknown>, changed: ReadonlySet<unknown>) => unknown,
      opts?: { keys?: readonly (string | null)[] },
    ): () => void;
  };
};

type Config = { keys?: string[]; slow: boolean; mutate: boolean; mutateMap: boolean };

const configOf = (c: unknown): Config => {
  if (typeof c !== 'object' || c === null) return { slow: false, mutate: false, mutateMap: false };
  const keys: unknown = Reflect.get(c, 'keys');
  return {
    ...(Array.isArray(keys) ? { keys: keys.map(String) } : {}),
    slow: Reflect.get(c, 'slow') === true,
    mutate: Reflect.get(c, 'mutate') === true,
    mutateMap: Reflect.get(c, 'mutateMap') === true,
  };
};

/** The object an item value's `m` holds under `x`, if it has one. */
const inMap = (v: unknown): object | undefined => {
  const m: unknown = typeof v === 'object' && v !== null ? Reflect.get(v, 'm') : undefined;
  const x: unknown = m instanceof Map ? m.get('x') : undefined;
  return typeof x === 'object' && x !== null ? x : undefined;
};

/** The `n` of an item value. */
const nOf = (v: unknown): unknown =>
  typeof v === 'object' && v !== null ? Reflect.get(v, 'n') : v;

export default {
  start(ctx: Ctx): void {
    const c = configOf(ctx.config);
    let calls = 0;
    ctx.bus.watch(
      items,
      (view) => {
        calls++;
        const entries = [...view].map(([k, v]) => [k, nOf(v)] as const);
        let frozen: boolean | undefined;
        let mutateThrew: boolean | undefined;
        const first: unknown = [...view.values()][0];
        if (c.mutate && typeof first === 'object' && first !== null) {
          frozen = Object.isFrozen(first);
          try {
            // Sets as an assignment does: on a frozen object it throws.
            Object.assign(first, { n: -1 });
            mutateThrew = false;
          } catch {
            mutateThrew = true;
          }
        }
        const held = inMap(first);
        const mapY: unknown = held ? Reflect.get(held, 'y') : undefined;
        let mapFrozen: boolean | undefined;
        let mapMutateThrew: boolean | undefined;
        if (c.mutateMap && held) {
          mapFrozen = Object.isFrozen(held);
          try {
            Object.assign(held, { y: -1 });
            mapMutateThrew = false;
          } catch {
            mapMutateThrew = true;
          }
        }
        void ctx.bus.publish(report, {
          id: ctx.id,
          resets: {},
          ports: 0,
          seen: calls,
          calls,
          entries,
          ...(frozen === undefined ? {} : { frozen, mutateThrew }),
          ...(mapFrozen === undefined ? {} : { mapFrozen, mapMutateThrew }),
          ...(held ? { mapY } : {}),
        });
        // Never settles after its first view: the hub skips it at the deadline.
        if (c.slow && calls > 1) return new Promise(() => {});
        return undefined;
      },
      c.keys ? { keys: c.keys } : undefined,
    );
  },
};
