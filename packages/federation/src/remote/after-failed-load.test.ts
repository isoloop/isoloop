// A remote whose load failed after its container started has a runtime in the
// realm, and its copies are in the share scope, where the next remote's runtime
// can use them, or put objects of its own in their place. In a file of its own,
// for a fresh realm.
import * as probe from 'iso-fixture-probe';
import { expect, inject, it } from 'vitest';
import { createRemoteLoader, type SharedModules } from '../loader';

const entry = (name: string) => ({ entry: `${inject('remotes')}${name}/remoteEntry.js` });

function loaderOf(shared: SharedModules) {
  const said: string[] = [];
  const loader = createRemoteLoader({
    remotes: { rsbuildVersion: entry('rsbuildVersion'), vite: entry('vite') },
    shared,
    warn: (m) => {
      if (m.includes('"iso-fixture-probe"')) said.push(m);
    },
  });
  return { loader, said };
}

it('names a failed remote for the version it shares, and not the one loaded next', async () => {
  const { loader, said } = loaderOf({
    'iso-fixture-probe': { version: '1.0.0', import: () => Promise.resolve(probe) },
  });
  await expect(loader.load('rsbuildVersion/Nope')).rejects.toThrow('could not load');
  expect(said).toEqual([]);
  // It shares 1.0.0, the loader's version.
  await loader.load('vite/Hello.isolate');
  expect(said).toEqual([
    'mf: the loader provides "iso-fixture-probe" 1.0.0, but "rsbuildVersionRemote" shares 3.0.0',
  ]);
});

// After the test above, in its realm: both remotes have started.
it('names every build that shares a module the loader does not provide', async () => {
  const { loader, said } = loaderOf({});
  await loader.load('vite/Hello.isolate');
  expect(said).toEqual([
    `mf: the loader doesn't provide "iso-fixture-probe", shared by "rsbuildVersionRemote" and "viteRemote"; add it to defineMfLoader's shared`,
  ]);
});
