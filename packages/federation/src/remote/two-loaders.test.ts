// Two loaders in one worker, at different versions of a module, load the same
// remote. In a file of its own, for a fresh realm.
import * as probe from 'iso-fixture-probe';
import { expect, inject, it } from 'vitest';
import { createRemoteLoader } from '../loader';

const entry = { entry: `${inject('remotes')}vite/remoteEntry.js` };
const at = (version: string, warn: (m: string) => void) =>
  createRemoteLoader({
    remotes: { vite: entry },
    shared: { 'iso-fixture-probe': { version, import: () => Promise.resolve(probe) } },
    warn,
  });

// The remote's runtime puts the other loader's copy in this one's share scope.
it("doesn't say a remote shares the version another loader provides", async () => {
  const said: string[] = [];
  const a = at('2.0.0', (m) => said.push(m));
  const b = at('4.0.0', () => undefined);
  await b.load('vite/Hello.isolate');
  await a.load('vite/Hello.isolate');
  expect(said.filter((m) => m.includes('"iso-fixture-probe"'))).toEqual([
    'mf: the loader provides "iso-fixture-probe" 2.0.0, but "viteRemote" shares 1.0.0',
  ]);
});
