/*
 * `@isoloop/federation`, the host side (ADR 0027, point 5): `mfSource` gives
 * `KernelConfig.sources` the `mf` scheme, so a manifest's
 * `src: 'mf:<remote>/<expose>'` loads a Module Federation remote's exposed
 * module as an isolate. The worker side, `defineMfLoader`, is in
 * `@isoloop/federation/loader`, so the host's bundle never holds the
 * federation runtime.
 *
 * ```ts
 * import { createKernel } from '@isoloop/host';
 * import { mfSource } from '@isoloop/federation';
 * import mfLoader from './mf-loader.ts?isolate';
 *
 * const kernel = createKernel({
 *   workers,
 *   sources: {
 *     mf: mfSource({
 *       loader: mfLoader,
 *       remotes: { editor: { entry: 'https://editor.example.com/remoteEntry.js' } },
 *     }),
 *   },
 * });
 * kernel.spawn({ id: 'editor', src: 'mf:editor/Editor.isolate', surface });
 * ```
 */
import type { SourceScheme } from '@isoloop/host';
import { checkRemotes, splitId, type MfRemote, type MfRemotes } from './remote/remotes';

export type { MfRemote, MfRemotes } from './remote/remotes';

/**
 * The options of `mfSource`: the app's loader entry, and the remotes its
 * isolates may load.
 * @experimental
 */
export type MfSourceOptions = {
  /**
   * The URL of the app's loader entry, the module whose default export is
   * `defineMfLoader(...)`. Under `@isoloop/vite`,
   * `import mfLoader from './mf-loader.ts?isolate'` gives it; with another
   * bundler, build that module as a worker module and pass its URL.
   */
  loader: string;
  /** The remotes, by the name a `src` uses: `mf:<name>/<expose>`. */
  remotes: MfRemotes;
};

/**
 * The `mf` source scheme for `KernelConfig.sources`: a manifest's
 * `src: 'mf:<remote>/<expose>'` then loads the remote's exposed module
 * (`./<expose>`) in the isolate's worker, through the app's loader entry.
 *
 * Each remote's `entry` is resolved against the document, so the worker gets
 * an absolute URL, and the inspection feed shows it as an `mf:` isolate's
 * source. The entry must be an ES module (`library: { type: 'module' }`
 * in the remote's build); the loader refuses any other, naming the remote.
 *
 * @param o The loader entry's URL and the remotes.
 * @returns The scheme's config, for `sources: { mf: mfSource(...) }`.
 * @throws {TypeError} When a remote's name has a `/` or is empty, or an entry
 *   is missing or isn't a URL.
 * @example
 * ```ts
 * import { createKernel } from '@isoloop/host';
 * import { mfSource } from '@isoloop/federation';
 * import mfLoader from './mf-loader.ts?isolate';
 *
 * const app = createKernel({
 *   workers,
 *   sources: {
 *     mf: mfSource({
 *       loader: mfLoader,
 *       remotes: { engine: { entry: 'https://engine.example.com/remoteEntry.js' } },
 *     }),
 *   },
 * });
 * app.spawn({ id: 'engine', src: 'mf:engine/Engine.isolate' });
 * ```
 * @experimental
 */
export function mfSource(o: MfSourceOptions): SourceScheme {
  const base = typeof document === 'undefined' ? undefined : document.baseURI;
  const remotes: Record<string, MfRemote> = {};
  for (const [name, remote] of Object.entries(checkRemotes(o.remotes, 'mfSource'))) {
    let entry: string;
    try {
      entry = new URL(remote.entry, base).href;
    } catch {
      throw new TypeError(
        `mfSource: remote "${name}"'s entry ${JSON.stringify(remote.entry)} isn't a URL`,
      );
    }
    remotes[name] = { entry };
  }
  if (typeof o.loader !== 'string' || o.loader === '')
    throw new TypeError("mfSource: `loader` must be the loader entry's URL");
  return {
    loader: o.loader,
    data: { remotes },
    // The inspection feed and devtools show the remote's entry URL.
    detail: (rest) => {
      const remote = splitId(rest)?.remote;
      return remote === undefined ? rest : (remotes[remote]?.entry ?? rest);
    },
  };
}
