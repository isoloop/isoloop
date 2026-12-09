// A headless isolate that loads a remote with createRemoteLoader, as the
// module federation guide shows, sharing Preact and a subpath of it.
import { createRemoteLoader } from '@isoloop/federation/loader';
import { version } from 'preact/package.json';
import { report } from '../report';

export default {
  async start(ctx: { config?: unknown }): Promise<void> {
    await report('remote', async () => {
      const entry: unknown =
        typeof ctx.config === 'object' && ctx.config !== null
          ? Reflect.get(ctx.config, 'entry')
          : undefined;
      if (typeof entry !== 'string') throw new Error('config.entry is missing');
      const remotes = createRemoteLoader({
        remotes: { fake: { entry } },
        shared: {
          preact: { version, import: () => import('preact') },
          'preact/hooks': { version, import: () => import('preact/hooks') },
        },
      });
      const mod: unknown = await remotes.load('fake/shared');
      const describe: unknown =
        typeof mod === 'object' && mod !== null ? Reflect.get(mod, 'describe') : undefined;
      if (typeof describe !== 'function') throw new Error('fake/shared has no describe()');
      const text: unknown = await Reflect.apply(describe, undefined, []);
      return String(text);
    });
  },
};
