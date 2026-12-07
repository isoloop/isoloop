/*
 * Source schemes (ADR 0027, points 1 to 4): a manifest `src` of the form
 * `<scheme>:<rest>`, with `<scheme>` registered in `KernelConfig.sources`, is
 * loaded in the worker by the scheme's loader module instead of `import(src)`.
 * Core knows no scheme by name; `mf` comes from `@isoloop/federation`.
 */

/**
 * One source scheme in `KernelConfig.sources`: the module the worker imports
 * to load a `<scheme>:<rest>` src, and plain data it gets with each load.
 *
 * The loader module's default export has `load(rest, data)`, which returns
 * the isolate module (or a promise of it): an object whose `default` is the
 * isolate definition, as `import()` would give. A pool's worker imports each
 * loader module once, and its members share it.
 * @experimental
 */
export type SourceScheme = {
  /** The loader module's URL, resolved against the document. */
  loader: string;
  /**
   * Passed to the loader's `load` as its second argument. It must survive
   * `structuredClone`, so it carries no functions; `createKernel` throws
   * `invalid_config` otherwise. Default `null`.
   */
  data?: unknown;
  /**
   * What the inspection feed and the devtools panel show as an isolate's
   * source, given the `src` after `<scheme>:`. It runs on the page, never in
   * a worker. Default: that `rest` as written.
   * @experimental
   */
  detail?: (rest: string) => string;
};

/** URL schemes a `src` may use as before; they can't be registered (ADR 0027, point 2). */
const URL_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'blob', 'data', 'file']);

/** Names `KernelConfig.sources` can't take: the URL schemes, and Isoloop's own. */
export const RESERVED_SCHEMES: readonly string[] = [...URL_SCHEMES, 'isoloop'];

/** Starts with a letter, so a scheme can't be read as a number or a flag (ADR 0027, point 2). */
const NAME = /^[a-z][a-z0-9-]*$/;

/** Why `sources` is malformed, or undefined when it's fine. */
export function sourcesProblem(sources: unknown): string | undefined {
  if (typeof sources !== 'object' || sources === null || Array.isArray(sources))
    return '`sources` must be an object of schemes by name';
  for (const [name, scheme] of Object.entries(sources)) {
    if (!NAME.test(name))
      return `sources: ${JSON.stringify(name)} isn't a scheme name (a lowercase letter, then lowercase letters, digits and -)`;
    if (RESERVED_SCHEMES.includes(name))
      return `sources: ${JSON.stringify(name)} is reserved (${RESERVED_SCHEMES.join(', ')})`;
    const loader: unknown =
      typeof scheme === 'object' && scheme !== null ? Reflect.get(scheme, 'loader') : undefined;
    if (typeof loader !== 'string' || loader === '')
      return `sources.${name}: \`loader\` must be the loader module's URL`;
    const detail: unknown = Reflect.get(scheme, 'detail');
    if (detail !== undefined && typeof detail !== 'function')
      return `sources.${name}: \`detail\` must be a function of the src after "${name}:"`;
    try {
      structuredClone(Reflect.get(scheme, 'data'));
    } catch (err) {
      return `sources.${name}: \`data\` must survive structuredClone, so it carries no functions (${err instanceof Error ? err.message : String(err)})`;
    }
  }
  return undefined;
}

/** How a `src` is loaded. */
export type SrcKind =
  /** A URL, resolved against the document and imported, as before schemes. */
  | { kind: 'url' }
  /** Through a registered scheme's loader. */
  | { kind: 'scheme'; scheme: string; rest: string }
  /** `<scheme>:`, without `//`, that is neither registered nor a URL scheme. */
  | { kind: 'unknown'; scheme: string };

// A URL scheme per RFC 3986: a letter, then letters, digits, `+`, `-` or `.`.
const LEADING_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;

/** Reads a manifest `src` against the registered schemes. */
export function srcKind(src: string, sources: Readonly<Record<string, SourceScheme>>): SrcKind {
  const match = LEADING_SCHEME.exec(src);
  if (!match) return { kind: 'url' };
  const scheme = match[1] ?? '';
  if (Object.hasOwn(sources, scheme))
    return { kind: 'scheme', scheme, rest: src.slice(scheme.length + 1) };
  if (URL_SCHEMES.has(scheme.toLowerCase())) return { kind: 'url' };
  // `<scheme>://` is a URL with an authority, as a browser extension's
  // `chrome-extension://…` is: it loads as a URL, as it did before schemes.
  if (src.startsWith('//', scheme.length + 1)) return { kind: 'url' };
  return { kind: 'unknown', scheme };
}

/**
 * What the feed shows for a scheme `src`: the scheme's `detail(rest)`, or
 * `rest` when it has none, it throws, or it returns something other than a
 * string.
 */
export function sourceDetail(scheme: SourceScheme | undefined, rest: string): string {
  if (scheme?.detail === undefined) return rest;
  try {
    const detail: unknown = scheme.detail(rest);
    return typeof detail === 'string' ? detail : rest;
  } catch {
    return rest;
  }
}
