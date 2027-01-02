/*
 * What an `import()` rejection says about its cause (#652). A module loader
 * that can't fetch a module rejects with a `TypeError`, but so does a module
 * that throws one while it evaluates (`null.x`), so the type alone can't tell
 * them apart. The engines word a failed fetch their own way:
 *
 * - Chromium: "Failed to fetch dynamically imported module: <url>"
 * - Firefox: "error loading dynamically imported module: <url>"
 * - WebKit: "Importing a module script failed." and, when CORS denies it,
 *   "Cross-origin script load denied by Cross-Origin Resource Sharing policy."
 *
 * A rejection whose message matches none of these isn't taken for a fetch
 * failure: the caller adds no hint, and the engine's own message still shows.
 */
const FETCH_FAILED = [
  'Failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'Importing a module script failed',
  'Cross-origin script load denied',
];

/** Whether an `import()` rejection can be a failed fetch (network, status or CORS), not an error the module threw. */
export function isFetchFailure(err: unknown): boolean {
  try {
    return err instanceof TypeError && FETCH_FAILED.some((phrase) => err.message.includes(phrase));
  } catch {
    // The module threw something that can't be looked at, such as a revoked `Proxy`.
    return false;
  }
}
