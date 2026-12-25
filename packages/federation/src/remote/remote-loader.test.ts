// The conformance suite of `createRemoteLoader` (ADR 0027, point 9): the same
// checks against a hand-written remote and against real remotes built with
// the Vite plugin and with Rsbuild (ESM entry), on all three engines. A bump
// of `@module-federation/runtime` must pass it. The remotes are built by
// src/__fixtures__/remotes/build.ts, the project's global setup.
import * as probe from 'iso-fixture-probe';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import { createRemoteLoader, type RemoteLoader, type SharedModules } from '../loader';

const fake = new URL('../__fixtures__/fake-remote.ts', import.meta.url).href;
const plain = new URL('../__fixtures__/plain-remote.ts', import.meta.url).href;
// Built, and served from their own origin, by the project's global setup.
const built = (name: string) => `${inject('remotes')}${name}/remoteEntry.js`;

Reflect.set(globalThis, Symbol.for('isoloop.test.probe'), probe.token);
const shared: SharedModules = {
  'iso-fixture-probe': { version: '1.0.0', import: () => Promise.resolve(probe) },
};

/** A fresh copy of an entry: the query gives a new module, so a new container. */
let copies = 0;
const fresh = (entry: string) => `${entry}?copy=${++copies}`;

type Described = { remote: string; probe: string };

async function described(mod: unknown): Promise<Described> {
  const fn: unknown = typeof mod === 'object' && mod !== null ? Reflect.get(mod, 'describe') : 0;
  if (typeof fn !== 'function') throw new Error('no describe export');
  const d: unknown = await Reflect.apply(fn, mod, []);
  const remote: unknown = typeof d === 'object' && d !== null ? Reflect.get(d, 'remote') : 0;
  const got: unknown = typeof d === 'object' && d !== null ? Reflect.get(d, 'probe') : 0;
  return { remote: String(remote), probe: String(got) };
}

const defaultOf = (m: unknown): unknown =>
  typeof m === 'object' && m !== null ? Reflect.get(m, 'default') : undefined;

const messageOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('expected a rejection');
};

describe.each([
  { remote: 'fake', entry: () => fake },
  { remote: 'vite', entry: () => built('vite') },
  { remote: 'rsbuild', entry: () => built('rsbuild') },
])('createRemoteLoader against the $remote remote', ({ remote, entry }) => {
  let loader: RemoteLoader;
  let url: string;
  const warnings: string[] = [];

  beforeAll(() => {
    url = fresh(entry());
    loader = createRemoteLoader({
      remotes: { [remote]: { entry: url } },
      shared,
      warn: (m) => warnings.push(m),
    });
  });

  it('loads an exposed module, whose default export is the isolate', async () => {
    const mod = await loader.load(`${remote}/Hello.isolate`);
    const main: unknown = typeof mod === 'object' && mod !== null ? Reflect.get(mod, 'default') : 0;
    expect(typeof main === 'object' && main !== null && 'start' in main).toBe(true);
    expect((await described(mod)).remote).toBe(remote);
  });

  it("gives the remote the loader's shared module, not its own copy", async () => {
    expect((await described(await loader.load(`${remote}/Hello.isolate`))).probe).toBe('loader');
  });

  it('evaluates the exposed module once for two loads', async () => {
    const [a, b] = await Promise.all([
      loader.load(`${remote}/Hello.isolate`),
      loader.load(`${remote}/Hello.isolate`),
    ]);
    // The Vite remote wraps the module in a new object per load; what it
    // wraps is the same.
    expect(defaultOf(a)).toBeDefined();
    expect(defaultOf(a)).toBe(defaultOf(b));
  });

  it('names the remote, the expose and the entry when an expose is missing', async () => {
    const message = await messageOf(loader.load(`${remote}/Nope`));
    expect(message).toContain(`./Nope`);
    expect(message).toContain(`remote "${remote}"`);
    expect(message).toContain(url);
  });
});

describe('createRemoteLoader', () => {
  it('refuses a var entry, naming the remote and saying how to build it', async () => {
    const url = fresh(built('rsbuildVar'));
    const loader = createRemoteLoader({ remotes: { legacy: { entry: url } }, shared });
    const message = await messageOf(loader.load('legacy/Hello.isolate'));
    expect(message).toContain(`remote "legacy" (${url}) isn't an ES module entry`);
    expect(message).toContain("library: { type: 'module' }");
  });

  it('names the remote, the expose and the entry when the entry fails to load', async () => {
    const url = built('missing');
    const loader = createRemoteLoader({ remotes: { gone: { entry: url } } });
    const message = await messageOf(loader.load('gone/Hello.isolate'));
    expect(message).toContain(`could not load ./Hello.isolate from remote "gone" (${url})`);
  });

  it('says once per shared module the loader leaves to a remote, naming both', async () => {
    const warnings: string[] = [];
    const loader = createRemoteLoader({
      remotes: { fake: { entry: fresh(fake) } },
      shared,
      warn: (m) => warnings.push(m),
    });
    await loader.load('fake/Hello.isolate');
    await loader.load('fake/Hello.isolate');
    expect(warnings).toEqual([
      `mf: the shared module "fake-only" came with remote "fake"'s own copy, since the loader doesn't provide it; add it to defineMfLoader's shared`,
    ]);
  });

  it('says "a remote" when two loads ran at once', async () => {
    const warnings: string[] = [];
    const loader = createRemoteLoader({
      remotes: { fake: { entry: fresh(fake) }, vite: { entry: fresh(built('vite')) } },
      shared,
      warn: (m) => warnings.push(m),
    });
    await Promise.all([loader.load('fake/Hello.isolate'), loader.load('vite/Hello.isolate')]);
    expect(warnings).toEqual([
      `mf: the shared module "fake-only" came with a remote's own copy, since the loader doesn't provide it; add it to defineMfLoader's shared`,
    ]);
  });

  it('says "a remote" about another version when two loads ran at once', async () => {
    const warnings: string[] = [];
    // A build that no other test here loads: a copy already in the realm's
    // share scopes gives no message.
    const loader = createRemoteLoader({
      remotes: { fake: { entry: fresh(fake) }, vite: { entry: fresh(built('viteVersion')) } },
      shared: {
        'iso-fixture-probe': { version: '9.9.9', import: () => Promise.resolve(probe) },
      },
      warn: (m) => warnings.push(m),
    });
    await Promise.all([loader.load('fake/Hello.isolate'), loader.load('vite/Hello.isolate')]);
    const about = warnings.filter((m) => m.includes('"iso-fixture-probe"'));
    expect(about).toHaveLength(1);
    expect(about[0]).toContain(
      'mf: a remote brought "iso-fixture-probe" 3.0.0, and the loader provides 9.9.9;',
    );
  });

  it("can't tell which copy a remote that isn't recorded as a user has, after another load", async () => {
    const warnings: string[] = [];
    const loader = createRemoteLoader({
      remotes: { fake: { entry: fresh(fake) }, plain: { entry: fresh(plain) } },
      shared,
      warn: (m) => warnings.push(m),
    });
    await loader.load('fake/Hello.isolate');
    await loader.load('plain/Hello.isolate');
    expect(warnings.filter((m) => m.includes('"iso-fixture-probe"'))).toEqual([
      `mf: remote "plain" brought "iso-fixture-probe" 0.1.0, and the loader provides 1.0.0; the loader can't tell which copy it uses, because another load may have taken the loader's 1.0.0`,
    ]);
  });

  it.each(['', 'nope', '/x', 'x/'])('refuses the id %j', async (id) => {
    const loader = createRemoteLoader({ remotes: { fake: { entry: fake } } });
    expect(await messageOf(loader.load(id))).toBe(
      `mf: ${JSON.stringify(id)} isn't <remote>/<expose>`,
    );
  });

  it('names the remotes it knows when asked for another', async () => {
    const loader = createRemoteLoader({ remotes: { a: { entry: fake }, b: { entry: fake } } });
    expect(await messageOf(loader.load('c/X'))).toBe('mf: no remote named "c" (known: a, b)');
  });

  it("adds remotes, and refuses a known name's other entry", () => {
    const loader = createRemoteLoader({ remotes: { a: { entry: fake } } });
    expect(() => loader.add({ a: { entry: fake }, b: { entry: fake } })).not.toThrow();
    expect(() => loader.add({ a: { entry: `${fake}?other` } })).toThrow(
      /remote "a" is already .+, not .+\?other/,
    );
  });

  it.each([
    [{ '': { entry: fake } }, '"" isn\'t a remote name'],
    [{ 'a/b': { entry: fake } }, '"a/b" isn\'t a remote name'],
    [{ a: {} }, 'remote "a" needs `entry`'],
  ])('refuses malformed remotes %j', (remotes, message) => {
    // Malformed input, which the types would refuse, so through Reflect.
    expect(() => {
      Reflect.apply(createRemoteLoader, undefined, [{ remotes }]);
    }).toThrow(message);
  });
});
