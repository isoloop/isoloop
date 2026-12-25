// What an earlier remote does while a later one loads doesn't change whom the
// message names. In a file of its own, for a fresh realm.
import * as probe from 'iso-fixture-probe';
import { expect, inject, it } from 'vitest';
import { createRemoteLoader } from '../loader';

const fake = new URL('../__fixtures__/fake-remote.ts', import.meta.url).href;
const built = (name: string) => ({ entry: `${inject('remotes')}${name}/remoteEntry.js` });
Reflect.set(globalThis, Symbol.for('isoloop.test.probe'), probe.token);

const call = async (mod: unknown, name: string): Promise<unknown> => {
  const fn: unknown = typeof mod === 'object' && mod !== null ? Reflect.get(mod, name) : 0;
  if (typeof fn !== 'function') throw new Error(`no ${name} export`);
  return Reflect.apply(fn, mod, []);
};

/** Whether a build with this name has a runtime in the realm. */
function started(name: string): boolean {
  const instances: unknown = Reflect.get(
    Object(Reflect.get(globalThis, '__FEDERATION__')),
    '__INSTANCES__',
  );
  return Array.isArray(instances) && instances.some((i) => Reflect.get(Object(i), 'name') === name);
}

function loaderAt(version: string, remotes: Record<string, { entry: string }>) {
  const said: string[] = [];
  const loader = createRemoteLoader({
    remotes,
    shared: { 'iso-fixture-probe': { version, import: () => Promise.resolve(probe) } },
    warn: (m) => {
      if (m.includes('"iso-fixture-probe"')) said.push(m);
    },
  });
  return { loader, said };
}

// The remote brings 1.0.0, not as a singleton, and keeps it: 2.0.0 is out of its range.
it("names a remote that keeps its own copy while an earlier one takes the loader's", async () => {
  const { loader, said } = loaderAt('2.0.0', {
    fake: { entry: fake },
    rsbuildNs: built('rsbuildNs'),
  });
  const earlier = await loader.load('fake/Hello.isolate');
  const later = loader.load('rsbuildNs/Hello.isolate');
  expect(await call(earlier, 'describe')).toMatchObject({ probe: 'loader' });
  expect(await call(await later, 'describe')).toMatchObject({ probe: 'own' });
  expect(said).toEqual([
    'mf: the loader provides "iso-fixture-probe" 2.0.0, but "rsbuildNsRemote" shares 1.0.0',
  ]);
});

// A Vite remote's runtime joins the list first, and puts its copies in the
// share scope later. The next load starts in between.
it('names a third remote, not the one that loads while it starts', async () => {
  const { loader, said } = loaderAt('1.0.0', {
    viteOpens: built('viteOpens'),
    rsbuild: built('rsbuild'),
  });
  const opens = call(await loader.load('viteOpens/Opens.isolate'), 'open');
  await expect.poll(() => started('viteVersionRemote'), { interval: 0 }).toBe(true);
  // It shares 1.0.0, the loader's version.
  await loader.load('rsbuild/Hello.isolate');
  await opens;
  expect(said).toEqual([
    'mf: the loader provides "iso-fixture-probe" 1.0.0, but "viteVersionRemote" shares 3.0.0',
  ]);
});
