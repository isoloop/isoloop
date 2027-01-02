// Visual test isolate that asks for two canvases of its own.
type Ctx = { root?: Element; host: { requestCanvas(node: unknown): Promise<unknown> } };

export default {
  async start(ctx: Ctx): Promise<void> {
    const canvases = [document.createElement('canvas'), document.createElement('canvas')];
    ctx.root?.append(...canvases);
    await Promise.all(canvases.map((c) => ctx.host.requestCanvas(c)));
  },
};
