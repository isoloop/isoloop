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
/** What a remote's build shares: the probe, and two of its subpaths. */
type Sharing = { singleton: boolean; version?: string };

const shareOf = ({ singleton, version }: Sharing): Record<string, object> => {
  const config = { singleton, requiredVersion: '^1.0.0', ...(version ? { version } : {}) };
  return {
    'iso-fixture-probe': config,
    // A subpath with a package.json of its own (0.5.0), as `preact/hooks` has.
    'iso-fixture-probe/sub': config,
    // A subpath whose package.json has no `version`, as preact 11's subpaths.
    'iso-fixture-probe/nover': config,
  };
};

// How each build shares: as singletons; without `singleton` (the `Ns` builds);
// with `version` set to 3.0.0, which no package.json has (the `Version` builds).
const sharings = {
  singleton: { singleton: true },
  plain: { singleton: false },
  versioned: { singleton: true, version: '3.0.0' },
};

async function viteRemote(name: string, sharing: Sharing): Promise<void> {
  // The Vite plugin turns itself off when it sees a test runner, as it does
  // here, in Vitest's global setup.
  process.env.MFE_VITE_NO_TEST_ENV_CHECK = 'true';
  await build({
    mode: 'production',
    root: here,
    configFile: false,
    logLevel: 'warn',
    base: './',
    define: { REMOTE_NAME: JSON.stringify(name) },
    build: {
      outDir: `${dist}${name}`,
      emptyOutDir: true,
      target: 'esnext',
      minify: false,
      rolldownOptions: { input: { stub: `${here}stub.js` } },
    },
    plugins: [
      federation({
        name: `${name}Remote`,
        filename: 'remoteEntry.js',
        exposes,
        shared: shareOf(sharing),
        dts: false,
      }),
    ],
  });
}

async function rsbuildRemote(
  name: string,
  esm: boolean,
  sharing: Sharing = { singleton: true },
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
          shared: shareOf(sharing),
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
  // One after another: the builds share the process's environment.
  await viteRemote('vite', sharings.singleton);
  await rsbuildRemote('rsbuild', true, sharings.singleton);
  await viteRemote('viteNs', sharings.plain);
  await rsbuildRemote('rsbuildNs', true, sharings.plain);
  await viteRemote('viteVersion', sharings.versioned);
  await rsbuildRemote('rsbuildVersion', true, sharings.versioned);
  await rsbuildRemote('rsbuildVar', false);
  const server = await serve();
  project.provide('remotes', server.url);
  return server.close;
}
