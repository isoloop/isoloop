// A remote whose load failed after its container started leaves its copies in
// the share scope, and the runtime puts the next remote's name on them. In a
// file of its own, for a fresh realm.
import * as probe from 'iso-fixture-probe';
import { expect, inject, it } from 'vitest';
import { createRemoteLoader } from '../loader';

const entry = (name: string) => ({ entry: `${inject('remotes')}${name}/remoteEntry.js` });

it("doesn't name a version as a remote's when a failed one brought it", async () => {
  const said: string[] = [];
  const loader = createRemoteLoader({
    remotes: { rsbuildVersion: entry('rsbuildVersion'), rsbuild: entry('rsbuild') },
    shared: { 'iso-fixture-probe': { version: '1.0.0', import: () => Promise.resolve(probe) } },
    warn: (m) => {
      if (m.includes('"iso-fixture-probe"')) said.push(m);
    },
  });
  await expect(loader.load('rsbuildVersion/Nope')).rejects.toThrow('could not load');
  // It brings 1.0.0, the loader's version, so there is nothing to say.
  await loader.load('rsbuild/Hello.isolate');
  expect(said).toEqual([]);
});
