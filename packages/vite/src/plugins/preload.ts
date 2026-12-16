/*
 * Lazy `import()`s in isolates (#634). A build wraps each lazy import of a
 * chunk that has imports or CSS of its own in Vite's preload helper, which
 * adds `<link>` tags to the page's `document` before importing. In a worker
 * there is no page to preload into: a visual isolate's `document` is the DOM
 * subset, which rejects the helper's selector and never fires a `<link>`'s
 * `load`, and a headless isolate has no `document` at all. So the helper
 * imports the chunk directly when it runs in a worker, and works as Vite
 * wrote it on the page.
 *
 * The helper is Vite's own module, loaded by its native plugin where no
 * plugin hook sees it, so the patch is made to each chunk that holds it, at
 * `renderChunk`, before minification renames it. The guard goes at the end
 * of the helper's first line, so no line moves and the sourcemap holds.
 */
import type { Plugin } from 'vite';

/** The helper's first line, as Vite writes it: `__vitePreload = function preload(baseModule, deps, importerUrl) {`. */
const HELPER = /\b__vitePreload[\w$]*\s*=\s*function\s+preload\s*\(\s*([\w$]+)\s*,[^)]*\)\s*\{/g;
/** A string only the helper has, to notice a helper this patch no longer matches. */
const MARK = 'meta[property=csp-nonce]';

/**
 * `code` with a worker guard at the start of each copy of Vite's preload
 * helper, or `null` when it has none.
 *
 * @internal
 */
export function guardPreload(code: string): string | null {
  let found = false;
  const out = code.replace(HELPER, (line: string, base: string) => {
    found = true;
    return `${line}if (typeof WorkerGlobalScope !== "undefined") return ${base}();`;
  });
  return found ? out : null;
}

/** A build's chunks: Vite's preload helper imports directly when it runs in a worker. */
export function preloadPlugin(): Plugin {
  return {
    name: 'isoloop:preload',
    apply: 'build',
    enforce: 'pre',
    renderChunk(code, chunk) {
      const out = guardPreload(code);
      if (out !== null) return { code: out, map: null };
      if (code.includes(MARK)) {
        this.warn(
          `@isoloop/vite: ${chunk.fileName} has a preload helper this version can't patch, so a lazy import() of a chunk with imports or CSS may fail in an isolate`,
        );
      }
      return null;
    },
  };
}
