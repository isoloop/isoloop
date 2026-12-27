// A headless isolate on the real runtime whose module keeps loading until a
// test lets it go: it says `loading` on the BroadcastChannel its URL names
// (`?gate=<name>`), then waits for `go` there. Started, it subscribes to a
// memory topic and a persistent one, watches a third, and reports what it
// has. Typed structurally: host may not import @isoloop/runtime.
import { count, notes, report, saved } from './contracts';

type Ctx = {
  id: string;
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    subscribe(
      topic: unknown,
      fn: (r: { value: unknown }) => void,
      opts?: { from?: string },
    ): () => void;
    watch(topic: unknown, onView: (view: ReadonlyMap<string | null, unknown>) => void): () => void;
  };
};

const gate = new BroadcastChannel(new URL(import.meta.url).searchParams.get('gate') ?? '');
const go = new Promise<void>((resolve) => {
  gate.addEventListener('message', () => {
    resolve();
  });
});
gate.postMessage('loading');
await go;
gate.close();

export default {
  start(ctx: Ctx): void {
    const got: Record<string, unknown[]> = { count: [], saved: [], notes: [] };
    const send = (): void => {
      void ctx.bus.publish(report, { id: ctx.id, got: structuredClone(got) });
    };
    ctx.bus.subscribe(count, (r) => {
      got['count']?.push(r.value);
      send();
    });
    ctx.bus.subscribe(saved, (r) => {
      got['saved']?.push(r.value);
      send();
    });
    ctx.bus.watch(notes, (view) => {
      got['notes'] = [...view.values()];
      send();
    });
    send();
  },
};
