// The lists the messages are read from: what each bundler's build puts in its
// runtime's list, and what the loader does with a list it can't read, since a
// remote bundles a runtime of its own version. In a file of its own, for a
// fresh realm.
import { createInstance, getInstance } from '@module-federation/runtime';
import { afterEach, expect, inject, it } from 'vitest';
import { createRemoteLoader, type SharedModules } from '../loader';

const fake = new URL('../__fixtures__/fake-remote.ts', import.meta.url).href;
const plain = new URL('../__fixtures__/plain-remote.ts', import.meta.url).href;
const built = (name: string) => `${inject('remotes')}${name}/remoteEntry.js`;

function instances(): unknown[] {
  const list: unknown = Reflect.get(
    Object(Reflect.get(globalThis, '__FEDERATION__')),
    '__INSTANCES__',
  );
  if (!Array.isArray(list)) throw new Error('no list of runtimes');
  return list;
}

/** Adds an entry to the runtimes' list for one test. */
const added: unknown[] = [];
function join(one: unknown): void {
  added.push(one);
  instances().push(one);
}
afterEach(() => {
  for (const one of added.splice(0)) instances().splice(instances().indexOf(one), 1);
});

let copies = 0;
/** What a loader that provides `shared` says about `pkg` when it loads `entry`. */
async function said(
  shared: SharedModules,
  pkg = 'x',
  entry = `${fake}?copy=${++copies}`,
): Promise<string[]> {
  const out: string[] = [];
  const loader = createRemoteLoader({
    remotes: { r: { entry } },
    shared,
    warn: (m) => {
      if (m.includes(`"${pkg}"`)) out.push(m);
    },
  });
  await loader.load('r/Hello.isolate');
  return out;
}
const PROBE = 'iso-fixture-probe';
const x: SharedModules = { x: { version: '1.0.0', import: () => Promise.resolve({}) } };

// A bump of the runtime, or of a build plugin, that moves the name or the
// versions fails here.
it.each([
  ['viteVersion', { probe: '3.0.0', sub: '3.0.0', nover: '3.0.0' }],
  ['rsbuildVersion', { probe: '3.0.0', sub: '3.0.0', nover: '3.0.0' }],
  ['vite', { probe: '1.0.0', sub: '1.0.0', nover: '1.0.0' }],
  ['rsbuild', { probe: '1.0.0', sub: '0.5.0', nover: '1.0.0' }],
])("%s's runtime lists its build's name and versions", async (name, versions) => {
  await said({}, PROBE, built(name));
  const one = getInstance((i) => i.name === `${name}Remote`);
  const listed = Object.entries(one?.options.shared ?? {}).map(([pkg, list]) => [
    pkg,
    list.map((s) => s.version),
  ]);
  expect(Object.fromEntries(listed)).toEqual({
    'iso-fixture-probe': [versions.probe],
    'iso-fixture-probe/sub': [versions.sub],
    'iso-fixture-probe/nover': [versions.nover],
  });
});

it.each([
  ['null', null],
  ['no name and no options', {}],
  ['no list', { name: 'odd', options: {} }],
  ['a module without a list', { name: 'odd', options: { shared: { x: null } } }],
  ['one object for a list', { name: 'odd', options: { shared: { x: { version: '2.0.0' } } } }],
  ['an empty place in a list', { name: 'odd', options: { shared: { x: [null] } } }],
  ['a copy without a version', { name: 'odd', options: { shared: { x: [{}] } } }],
  [
    'a list that throws',
    {
      name: 'odd',
      get options() {
        throw new Error('odd');
      },
    },
  ],
])('loads and says nothing when a runtime has %s', async (_, one) => {
  join(one);
  expect(await said(x)).toEqual([]);
});

it('reads a list whose copies have no share config', async () => {
  join({ name: 'old', options: { shared: { x: [{ version: '2.0.0' }] } } });
  expect(await said(x)).toEqual(['mf: the loader provides "x" 1.0.0, but "old" shares 2.0.0']);
});

// The loader's own runtimes are `isoloop-mf-<n>`.
it.each(['isoloop-mf-panel', 'isoloop-mf-1-panel', 'my-isoloop-mf-1'])(
  'names a build called %s, which only looks like a loader',
  async (name) => {
    join({ name, options: { shared: { x: [{ version: '2.0.0' }] } } });
    expect(await said(x)).toEqual([
      `mf: the loader provides "x" 1.0.0, but "${name}" shares 2.0.0`,
    ]);
  },
);

it.each([
  ['no name', {}],
  ['null for a name', { name: null }],
  // `JSON.stringify` throws on it.
  ['a bigint for a name', { name: 1n }],
])('says "a remote" for a list with %s', async (_, one) => {
  join({ ...one, options: { shared: { x: [{ version: '2.0.0' }] } } });
  expect(await said(x)).toEqual(['mf: the loader provides "x" 1.0.0, but a remote shares 2.0.0']);
});

// Both copies are in the share scope: one from a container without a runtime,
// one from a real remote whose list this hides.
it('says "a remote" for a copy that no list has, or whose list it cannot read', async () => {
  const provided = { [PROBE]: { version: '9.9.9', import: () => Promise.resolve({}) } };
  const one = getInstance((i) => i.name === 'rsbuildVersionRemote');
  if (!one) throw new Error('rsbuildVersion has no runtime');
  const { options } = one;
  Reflect.set(one, 'options', { ...options, shared: { [PROBE]: null } });
  try {
    const [message] = await said(provided, PROBE, plain);
    expect(message).toContain('"rsbuildRemote" shares 1.0.0');
    expect(message).toContain(', a remote shares 0.1.0');
    expect(message).not.toContain('rsbuildVersionRemote');
  } finally {
    Reflect.set(one, 'options', options);
  }
});

it('says "a remote" for a copy in a share scope of another name', async () => {
  // The runtime hands a container its map of share scopes with the options.
  const entry = `data:text/javascript,${encodeURIComponent(`
    export const init = (scope, _, { shareScopeMap }) => {
      shareScopeMap.other = { x: { '2.0.0': { version: '2.0.0' } } };
    };
    export const get = () => () => ({ default: {} });
  `)}`;
  expect(await said(x, 'x', entry)).toEqual([
    'mf: the loader provides "x" 1.0.0, but a remote shares 2.0.0',
  ]);
});

it('loads when a container left something odd in the share scope', async () => {
  const entry = `data:text/javascript,${encodeURIComponent(`
    export const init = (scope) => { scope.odd = null; };
    export const get = () => () => ({ default: {} });
  `)}`;
  await expect(said(x, 'x', entry)).resolves.toEqual([]);
});

it('loads when the list of runtimes is not a list', async () => {
  const loader = createRemoteLoader({ remotes: { fake: { entry: `${fake}?copy=${++copies}` } } });
  const federation: unknown = Reflect.get(globalThis, '__FEDERATION__');
  if (typeof federation !== 'object' || federation === null) throw new Error('no runtime');
  const list = instances();
  Reflect.set(federation, '__INSTANCES__', {});
  try {
    await expect(loader.load('fake/Hello.isolate')).resolves.toBeDefined();
  } finally {
    Reflect.set(federation, '__INSTANCES__', list);
  }
});

// The container's copy is at the version the build asks for.
it('names a remote whose copy has the version of an `import: false` build', async () => {
  join({
    name: 'asks',
    options: { shared: { [PROBE]: [{ version: '0.1.0', shareConfig: { import: false } }] } },
  });
  const provided = { [PROBE]: { version: '9.9.9', import: () => Promise.resolve({}) } };
  const [message] = await said(provided, PROBE, plain);
  expect(message).toMatch(/, a remote shares 0\.1\.0$/);
});

it('names a later build once the one it named is in step', async () => {
  const a = { name: 'a', options: { shared: { x: [{ version: '2.0.0' }] } } };
  join(a);
  const out: string[] = [];
  const loader = createRemoteLoader({
    remotes: { fake: { entry: `${fake}?copy=${++copies}` } },
    shared: x,
    warn: (m) => {
      if (m.includes('"x"')) out.push(m);
    },
  });
  await loader.load('fake/Hello.isolate');
  expect(out).toEqual(['mf: the loader provides "x" 1.0.0, but "a" shares 2.0.0']);
  join({ name: 'b', options: { shared: { x: [{ version: '3.0.0' }] } } });
  await loader.load('fake/Hello.isolate');
  expect(out).toHaveLength(1);
  a.options.shared.x = [{ version: '1.0.0' }];
  // A worker that starts again has a new loader.
  expect(await said(x)).toEqual(['mf: the loader provides "x" 1.0.0, but "b" shares 3.0.0']);
});

it('gives each version of a build once', async () => {
  const copy = { get: () => Promise.resolve(() => ({})) };
  createInstance({
    name: 'layers',
    remotes: [],
    shared: {
      x: [
        { ...copy, version: '2.0.0' },
        { ...copy, version: '2.0.0', shareConfig: { layer: 'b', requiredVersion: false } },
        { ...copy, version: '3.0.0' },
      ],
    },
  });
  expect(await said(x)).toEqual([
    'mf: the loader provides "x" 1.0.0, but "layers" shares 2.0.0, "layers" shares 3.0.0',
  ]);
  expect(await said({})).toContain(
    `mf: the loader doesn't provide "x", shared by "layers"; add it to defineMfLoader's shared`,
  );
});

// Two schemes on two loader modules are two loaders in one worker. Each has its
// own shared modules, and reads the lists of every build there.
it("doesn't take what another loader provides for what a remote shares", async () => {
  createRemoteLoader({
    remotes: {},
    shared: { 'only-there': { version: '2.0.0', import: () => Promise.resolve({}) } },
  });
  const out: string[] = [];
  const loader = createRemoteLoader({
    remotes: { fake: { entry: `${fake}?copy=${++copies}` } },
    shared: { 'only-there': { version: '1.0.0', import: () => Promise.resolve({}) } },
    warn: (m) => out.push(m),
  });
  await loader.load('fake/Hello.isolate');
  expect(out.filter((m) => m.includes('only-there'))).toEqual([]);
});
