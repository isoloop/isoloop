// Builds the real remotes the federation tests load (ADR 0027, point 9): one
// with the Vite plugin, one with Rsbuild and an ESM entry, and one with
// Rsbuild's default `var` entry, which the loader must refuse. Vitest runs it
// as the federation project's global setup, so CI builds them on every run,
// and serves them from their own origin, with CORS, as a team's remotes
// would be: the tests get its URL as `inject('remotes')`.
import { readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { federation } from '@module-federation/vite';
import { createRsbuild } from '@rsbuild/core';
import { build } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The origin the built remotes are served from, ending in `/`. */
    remotes: string;
  }
}

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = `${here}dist/`;

const exposes = { './Hello.isolate': './hello.ts' };
const shared = {
  'iso-fixture-probe': { singleton: true, requiredVersion: '^1.0.0' },
  // A subpath with a package.json of its own (0.5.0), as `preact/hooks` has.
  'iso-fixture-probe/sub': { singleton: true, requiredVersion: '^1.0.0' },
  // A subpath whose package.json has no `version`, as preact 11's subpaths.
  'iso-fixture-probe/nover': { singleton: true, requiredVersion: '^1.0.0' },
};

/** The same, with `version` set to the probe root's, as a build can choose. */
const sharedWithVersion = Object.fromEntries(
  Object.entries(shared).map(([name, config]) => [name, { ...config, version: '1.0.0' }]),
);

async function viteRemote(): Promise<void> {
  // The Vite plugin turns itself off when it sees a test runner, as it does
  // here, in Vitest's global setup.
  process.env.MFE_VITE_NO_TEST_ENV_CHECK = 'true';
  await build({
    mode: 'production',
    root: here,
    configFile: false,
    logLevel: 'warn',
    base: './',
    define: { REMOTE_NAME: JSON.stringify('vite') },
    build: {
      outDir: `${dist}vite`,
      emptyOutDir: true,
      target: 'esnext',
      minify: false,
      rolldownOptions: { input: { stub: `${here}stub.js` } },
    },
    plugins: [
      federation({ name: 'viteRemote', filename: 'remoteEntry.js', exposes, shared, dts: false }),
    ],
  });
}

async function rsbuildRemote(
  name: string,
  esm: boolean,
  sharedConfig: Record<string, object> = shared,
): Promise<void> {
  const rsbuild = await createRsbuild({
    cwd: here,
    loadEnv: false,
    rsbuildConfig: {
      source: {
        entry: { index: './stub.js' },
        define: { REMOTE_NAME: JSON.stringify(name) },
      },
      output: {
        target: 'web',
        distPath: { root: `${dist}${name}` },
        cleanDistPath: true,
        minify: false,
        assetPrefix: 'auto',
        ...(esm ? { module: true } : {}),
      },
      tools: { htmlPlugin: false },
      plugins: [
        pluginModuleFederation({
          name: `${name}Remote`,
          filename: 'remoteEntry.js',
          exposes,
          shared: sharedConfig,
          dts: false,
          ...(esm ? { library: { type: 'module' } } : {}),
        }),
      ],
    },
  });
  await rsbuild.build();
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.map': 'application/json',
};

/** Serves `dist` on its own origin, with CORS; resolves to the origin. */
async function serve(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
    res.setHeader('Access-Control-Allow-Origin', '*');
    readFile(`${dist}${path.replace(/^\/+/, '')}`).then(
      (body) => {
        res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' });
        res.end(body);
      },
      () => {
        res.writeHead(404);
        res.end();
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address: string | AddressInfo | null = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Vitest's global setup: builds the three remotes and serves them. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  await rm(dist, { recursive: true, force: true });
  await viteRemote();
  await rsbuildRemote('rsbuild', true);
  await rsbuildRemote('rsbuildVersion', true, sharedWithVersion);
  await rsbuildRemote('rsbuildVar', false);
  const server = await serve();
  project.provide('remotes', server.url);
  return server.close;
}
