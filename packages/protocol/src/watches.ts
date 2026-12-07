/*
 * The `@isoloop/protocol/watches` entry (ADR 0023, point 47): the watch rules
 * and the watch-only connection, apart from the package's main entry so a
 * bundler can leave them out of code that never imports them. @internal
 */
export { createWatches, isThenable } from './topics/watches';
export type { Watches, WatchesOptions } from './topics/watches';
export { createWatchConnection } from './topics/watch-connection';
export type { WatchConnection, WatchConnectionOptions, WatchPort } from './topics/watch-connection';
