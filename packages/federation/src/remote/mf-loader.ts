/*
 * `defineMfLoader` (ADR 0027, points 5 and 6): the default export of the
 * app's loader entry. The runtime's bootstrap imports that module once per
 * worker and calls `load(rest, data)` for each `mf:` isolate, so the
 * federation instance made on the first load is the worker's only one, and a
 * pool's members share it and its shared modules.
 */
import { checkRemotes } from './remotes';
import { createRemoteLoader, type RemoteLoader, type SharedModules } from './remote-loader';

/**
 * The options of `defineMfLoader`.
 * @experimental
 */
export type MfLoaderOptions = {
  /**
   * The modules the loader provides to every remote, so a worker loads each
   * once. A React isolate needs `react`, `react-dom`, `react-dom/client` and
   * `react/jsx-runtime`; a Preact one `preact`, `preact/hooks` and
   * `preact/jsx-runtime`. Default: none.
   */
  shared?: SharedModules;
  /**
   * Called once per shared module a remote brings itself because `shared`
   * doesn't list it. Default `console.warn`.
   */
  warn?: (message: string) => void;
};

/**
 * What a source scheme's loader module exports by default: the runtime calls
 * `load(rest, data)` with the `src` after `mf:` and the scheme's data.
 * @experimental
 */
export type MfLoader = {
  /**
   * Loads `<remote>/<expose>` from the remotes `mfSource` gave.
   *
   * @param rest The `src` after `mf:`.
   * @param data The scheme's data, from `mfSource`.
   * @returns The exposed module, whose default export is the isolate.
   */
  load(rest: string, data: unknown): Promise<unknown>;
};

/**
 * The `mf` scheme's loader, as the default export of the app's loader entry,
 * built as a worker module. Its first load makes the worker's federation
 * instance, with the shared modules given here.
 *
 * @param o The shared modules, and where warnings go.
 * @returns The loader, to export as the module's default.
 * @example
 * ```ts
 * // mf-loader.ts, given to mfSource as `import mfLoader from './mf-loader.ts?isolate'`
 * import { defineMfLoader } from '@isoloop/federation/loader';
 *
 * const version = '19.3.1'; // the React the app bundles
 *
 * export default defineMfLoader({
 *   shared: {
 *     react: { version, import: () => import('react') },
 *     'react-dom': { version, import: () => import('react-dom') },
 *     'react-dom/client': { version, import: () => import('react-dom/client') },
 *     'react/jsx-runtime': { version, import: () => import('react/jsx-runtime') },
 *   },
 * });
 * ```
 * @experimental
 */
export function defineMfLoader(o: MfLoaderOptions = {}): MfLoader {
  let loader: RemoteLoader | undefined;
  return {
    load(rest, data) {
      const remotes: unknown =
        typeof data === 'object' && data !== null ? Reflect.get(data, 'remotes') : undefined;
      const checked = checkRemotes(remotes, 'mf loader');
      if (loader) loader.add(checked);
      else loader = createRemoteLoader({ remotes: checked, ...o });
      return loader.load(rest);
    },
  };
}
