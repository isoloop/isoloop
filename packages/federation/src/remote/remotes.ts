/*
 * The remotes both sides name: `mfSource` on the host, and the loader in the
 * worker, which gets them back as the scheme's data.
 */

/**
 * One remote: where its entry is.
 * @experimental
 */
export type MfRemote = {
  /**
   * The URL of the remote's `remoteEntry.js`, which must be an ES module.
   * `mfSource` resolves a relative URL against the document.
   */
  entry: string;
};

/**
 * Remotes by the name a `src` uses (`mf:<name>/<expose>`).
 * @experimental
 */
export type MfRemotes = Readonly<Record<string, MfRemote>>;

/** Checks remotes' shape, naming `who` in the error. */
export function checkRemotes(remotes: unknown, who: string): MfRemotes {
  assertRemotes(remotes, who);
  return remotes;
}

function assertRemotes(remotes: unknown, who: string): asserts remotes is MfRemotes {
  if (typeof remotes !== 'object' || remotes === null || Array.isArray(remotes))
    throw new TypeError(`${who}: \`remotes\` must be an object of remotes by name`);
  for (const [name, remote] of Object.entries(remotes)) {
    if (name === '' || name.includes('/'))
      throw new TypeError(`${who}: ${JSON.stringify(name)} isn't a remote name (non-empty, no /)`);
    const entry: unknown =
      typeof remote === 'object' && remote !== null ? Reflect.get(remote, 'entry') : undefined;
    if (typeof entry !== 'string' || entry === '')
      throw new TypeError(`${who}: remote "${name}" needs \`entry\`, its remoteEntry.js URL`);
  }
}

/** `<remote>/<expose>`, split; undefined when it isn't that shape. */
export function splitId(id: string): { remote: string; expose: string } | undefined {
  const slash = id.indexOf('/');
  if (slash <= 0 || slash === id.length - 1) return undefined;
  return { remote: id.slice(0, slash), expose: id.slice(slash + 1) };
}
