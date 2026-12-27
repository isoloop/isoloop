// A headless isolate on the real runtime whose module keeps loading until a
// test lets it go: it says `loading` on the BroadcastChannel its URL names
// (`?gate=<name>`), then waits for `go` there. Started, it subscribes to a
// memory topic and two persistent ones (from `?from=`, if given), watches a
// fourth, and reports what it has. What came of its first publish it says on
// the gate too, which works with no bus. Typed structurally: host may not
// import @isoloop/runtime.
import { count, kept, notes, report, saved } from './contracts';

type Ctx = {
  id: string;
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    subscribe(
      topic: unknown,
      fn: (r: { value: unknown }) => void,
      opts?: { from?: string; onReset?: () => void },
    ): () => void;
    watch(topic: unknown, onView: (view: ReadonlyMap<string | null, unknown>) => void): () => void;
  };
};

const params = new URL(import.meta.url).searchParams;
const from = params.get('from');
const gate = new BroadcastChannel(params.get('gate') ?? '');
const go = new Promise<void>((resolve) => {
  gate.addEventListener('message', () => {
    resolve();
  });
});
gate.postMessage('loading');
await go;

export default {
  start(ctx: Ctx): void {
    const got = {
      count: [] as unknown[],
      saved: [] as unknown[],
      kept: [] as unknown[],
      notes: [] as unknown[],
      resets: [] as string[],
    };
    const send = (): Promise<void> =>
      ctx.bus.publish(report, { id: ctx.id, got: structuredClone(got) });
    for (const [name, topic] of Object.entries({ count, saved, kept })) {
      const values = name === 'count' ? got.count : name === 'saved' ? got.saved : got.kept;
      ctx.bus.subscribe(
        topic,
        (r) => {
          values.push(r.value);
          void send();
        },
        {
          ...(from === null ? {} : { from }),
          onReset: () => {
            got.resets.push(name);
            void send();
          },
        },
      );
    }
    ctx.bus.watch(notes, (view) => {
      got.notes = [...view.values()];
      void send();
    });
    void send().then(
      () => {
        gate.postMessage('published');
      },
      (e: unknown) => {
        gate.postMessage(e instanceof Error ? Reflect.get(e, 'code') : String(e));
      },
    );
  },
};
