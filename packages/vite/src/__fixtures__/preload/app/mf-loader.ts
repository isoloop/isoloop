// The loader entry from the module federation guide, as written there.
import { defineMfLoader } from '@isoloop/federation/loader';
import { version } from 'preact/package.json'; // the root version, as Vite records it

export default defineMfLoader({
  shared: {
    preact: { version, import: () => import('preact') },
    'preact/hooks': { version, import: () => import('preact/hooks') },
    'preact/jsx-runtime': { version, import: () => import('preact/jsx-runtime') },
  },
});
