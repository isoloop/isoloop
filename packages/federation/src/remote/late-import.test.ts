// An earlier remote's lazy `import()` can take the loader's copy while a later
// remote loads, and the runtime doesn't say for whom it asked. In a file of its
// own: Vite remotes keep what they got for the realm, so it needs a fresh one,
// with the builds that keep their own copy first.
import * as probe from 'iso-fixture-probe';
import { expect, inject, it } from 'vitest';
import { createRemoteLoader } from '../loader';

const fake = new URL('../__fixtures__/fake-remote.ts', import.meta.url).href;
Reflect.set(globalThis, Symbol.for('isoloop.test.probe'), probe.token);

const describeOf = async (mod: unknown): Promise<unknown> => {
  const fn: unknown = typeof mod === 'object' && mod !== null ? Reflect.get(mod, 'describe') : 0;
  if (typeof fn !== 'function') throw new Error('no describe export');
  return Reflect.apply(fn, mod, []);
};

/** Loads `fake`, then `name` while `meanwhile` runs, with the loader at 2.0.0. */
async function after(name: string, meanwhile: (earlier: unknown) => Promise<unknown>) {
  const said: string[] = [];
  const loader = createRemoteLoader({
    remotes: {
      fake: { entry: `${fake}?for=${name}` },
      [name]: { entry: `${inject('remotes')}${name}/remoteEntry.js` },
    },
    shared: {
      'iso-fixture-probe': { version: '2.0.0', import: () => Promise.resolve(probe) },
    },
    warn: (m) => {
      if (m.includes('"iso-fixture-probe"')) said.push(m);
    },
  });
  const earlier = await loader.load('fake/Hello.isolate');
  const later = loader.load(`${name}/Hello.isolate`);
  await meanwhile(earlier);
  return { got: await describeOf(await later), said };
}

// Both bring 1.0.0, not as a singleton, and keep it: 2.0.0 is out of range.
it.each(['viteNs', 'rsbuildNs'])(
  "doesn't say %s uses the loader's copy when an earlier remote took it meanwhile",
  async (name) => {
    const { got, said } = await after(name, async (earlier) => {
      expect(await describeOf(earlier)).toMatchObject({ probe: 'loader' });
    });
    expect(got).toMatchObject({ probe: 'own' });
    expect(said).toEqual([
      `mf: remote "${name}" brought "iso-fixture-probe" 1.0.0, and the loader provides 2.0.0; the loader can't tell which copy it uses, because another load may have taken the loader's 2.0.0`,
    ]);
  },
);

// The runtime records who uses a copy, and that is how the loader knows here.
// A bump of the runtime or of a build plugin that stops recording it fails here.
it.each(['vite', 'rsbuild'])("says %s uses the loader's copy after another load", async (name) => {
  const { got, said } = await after(name, () => Promise.resolve());
  expect(got).toMatchObject({ probe: 'loader' });
  expect(said).toEqual([
    `mf: remote "${name}" brought "iso-fixture-probe" 1.0.0, and the loader provides 2.0.0; it uses the loader's 2.0.0, which is newer than its own, whatever range its build asks for`,
  ]);
});
