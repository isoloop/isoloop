// A module that keeps loading until a test lets it go: it says `loading` on
// the BroadcastChannel its URL names (`?gate=<name>`), then waits for `go`
// there. Started, it subscribes to `hello` and publishes its id, once.
type Ctx = {
  id: string;
  bus: {
    publish(topic: { name: string }, value: unknown): Promise<void>;
    subscribe(topic: { name: string }, fn: () => void): () => void;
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
    ctx.bus.subscribe({ name: 'hello' }, () => {});
    void ctx.bus.publish({ name: 'hello' }, ctx.id).catch(() => {});
  },
};
