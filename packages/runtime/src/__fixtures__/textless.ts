// Throws, or reports, a value that `String()` throws on. `?at=` says where.
const at = new URL(import.meta.url).searchParams.get('at');
const thrown: unknown = Object.create(null);

if (at === 'module') throw thrown;

export default {
  start(ctx: { reportError(error: unknown, o?: { fatal?: boolean }): void }): void {
    if (at === 'report') ctx.reportError(thrown, { fatal: false });
    else throw thrown;
  },
};
