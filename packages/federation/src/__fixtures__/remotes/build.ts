// Builds the real remotes the federation tests load (ADR 0027, point 9): one
// with the Vite plugin, one with Rsbuild and an ESM entry, and one with
// Rsbuild's default `var` entry, which the loader must refuse. Vitest runs it
// as the federation project's global setup, so CI builds them on every run,
// and serves them from their own origin, with CORS and the headers
// `isoloop()` sends on a remote's dev server, as a team's remotes would be:
// the tests get its URL as `inject('remotes')`.
import { readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { federation } from '@module-federation/vite';
import { createRsbuild } from '@rsbuild/core';
import { build } from 'vite';
import type { TestProject } from 'vitest/node';
// The plugin by its source, not by name: @isoloop/vite's own tests depend on
// @isoloop/federation, so a dependency back would make a cycle.
import { headersFor, isoloop } from '../../../../vite/src/index';
import { CHANNEL } from './lazy/channel';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The origin the built remotes are served from, ending in `/`. */
    remotes: string;
  }
}

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = `${here}dist/`;

const exposes = { './Hello.isolate': './hello.ts' };
// The Vite remotes also expose an isolate whose lazy imports have
// dependencies: a chunk with imports, and CSS.
const viteExposes = { ...exposes, './Lazy.isolate': './lazy.ts' };
// The Rsbuild remote exposes `./Lazy.isolate` too, whose only CSS is in a
// lazy chunk, an isolate that imports CSS statically and in a lazy chunk, and
// one that passes CSS to `ctx.styles` as a string.
const rsbuildExposes = {
  ...viteExposes,
  './Styled.isolate': './styled-both.ts',
  './Inline.isolate': './inline.ts',
};
// Expose isolates that load another remote, as their build's `remotes` say:
// at once, and when asked.
const outerExposes = {
  ...exposes,
  './Outer.isolate': './outer.ts',
  './Opens.isolate': './opens.ts',
};
// Exposes an isolate that imports the probe late.
const lateExposes = { ...exposes, './Late.isolate': './late.ts' };
/** What some remotes' builds have besides. */
type Other = {
  /** Another remote's build name to take, in place of its own. */
  as?: string;
  /** The entry of a remote that this one loads. */
  inner?: string;
  /** With `loaded-first`, `inner` starts when code asks for it, not with this remote. */
  shareStrategy?: 'loaded-first';
};
/** What a remote's build shares: the probe, and two of its subpaths; or nothing. */
type Sharing = { singleton: boolean; version?: string; import?: false } | 'nothing';

const shareOf = (sharing: Sharing): Record<string, object> => {
  if (sharing === 'nothing') return {};
  const config = { requiredVersion: '^1.0.0', ...sharing };
  return {
    'iso-fixture-probe': config,
    // A subpath with a package.json of its own (0.5.0), as `preact/hooks` has.
    'iso-fixture-probe/sub': config,
    // A subpath whose package.json has no `version`, as preact 11's subpaths.
    'iso-fixture-probe/nover': config,
  };
};

// How each build shares: as singletons; without `singleton` (the `Ns` builds);
// with `version` set to 3.0.0, which no package.json has (the `Version` builds);
// and with that version but no copy of their own (the `None` builds).
const sharings = {
  singleton: { singleton: true },
  plain: { singleton: false },
  versioned: { singleton: true, version: '3.0.0' },
  none: { singleton: true, version: '3.0.0', import: false },
} as const;

async function viteRemote(name: string, sharing: Sharing, other: Other = {}): Promise<void> {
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
    // As the guide's remote config: `isoloop()` keeps Vite's preload helper
    // out of lazy imports in a worker.
    plugins: [
      ...isoloop(),
      federation({
        name: `${other.as ?? name}Remote`,
        filename: 'remoteEntry.js',
        exposes: other.inner === undefined ? viteExposes : outerExposes,
        shared: shareOf(sharing),
        ...(other.shareStrategy && { shareStrategy: other.shareStrategy }),
        ...(other.inner !== undefined && {
          remotes: { inner: { type: 'module', name: 'inner', entry: other.inner } },
        }),
        dts: false,
      }),
    ],
  });
  if (other.inner === undefined) await checkLazy(`${dist}${name}/`);
}

/** Vite's preload helper with `isoloop()`'s worker guard as its first statement. */
const GUARDED =
  /__vitePreload[\w$]*\s*=\s*function\s+preload\s*\(\s*([\w$]+)[^)]*\)\s*\{\s*if \(typeof WorkerGlobalScope !== "undefined"\) return \1\(\);/;

/**
 * Fails the setup if a Vite remote's build no longer has what `./Lazy.isolate`
 * is there to test: lazy imports that preload dependencies, CSS among them,
 * through a helper that skips them in a worker. Without that, the test would
 * pass whether `isoloop()` works or not.
 */
async function checkLazy(out: string): Promise<void> {
  const files = await readdir(out, { recursive: true });
  const js = await Promise.all(
    files.filter((f) => f.endsWith('.js')).map((f) => readFile(`${out}${f}`, 'utf8')),
  );
  const lazy = js.find((c) => c.includes(CHANNEL)) ?? '';
  const problems = [
    /__vitePreload\(.*, __vite__mapDeps\(\[\d/.test(lazy) ? '' : 'no lazy import with dependencies',
    /__vite__mapDeps=.*\.css"/.test(lazy) && files.some((f) => f.endsWith('.css'))
      ? ''
      : 'no CSS among them',
    js.some((c) => GUARDED.test(c)) ? '' : "no worker guard in Vite's preload helper",
  ].filter(Boolean);
  if (problems.length > 0) throw new Error(`${out}: ./Lazy.isolate has ${problems.join(', ')}`);
}

async function rsbuildRemote(
  name: string,
  esm: boolean,
  sharing: Sharing = { singleton: true },
  exposed: Record<string, string> = exposes,
  other: Other = {},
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
          name: `${other.as ?? name}Remote`,
          filename: 'remoteEntry.js',
          exposes: exposed,
          shared: shareOf(sharing),
          dts: false,
          ...(esm ? { library: { type: 'module' } } : {}),
          ...(other.shareStrategy && { shareStrategy: other.shareStrategy }),
          ...(other.inner !== undefined && {
            remoteType: 'module',
            remotes: { inner: other.inner },
          }),
        }),
      ],
    },
  });
  await rsbuild.build();
}

/**
 * Fails the setup if the Rsbuild remote's build no longer has what
 * `./Styled.isolate` is there to test: a CSS file for the expose's static
 * import, another for its lazy one, and the runtime that loads them. Without
 * that, the tests would say nothing about CSS in a worker.
 */
async function checkStyled(out: string): Promise<void> {
  const files = await readdir(out, { recursive: true });
  const read = (names: string[]) => Promise.all(names.map((f) => readFile(`${out}${f}`, 'utf8')));
  const own = files.filter((f) => f.endsWith('__federation_expose_Styled.isolate.css'));
  const other = files.filter((f) => f.endsWith('.css') && !own.includes(f));
  const [exposed, lazy, js] = await Promise.all([
    read(own),
    read(other),
    read(files.filter((f) => f.endsWith('.js'))),
  ]);
  const problems = [
    exposed.some((c) => c.includes('.static')) ? '' : "no CSS file for the expose's static import",
    lazy.some((c) => c.includes('.lazy')) ? '' : 'no CSS file for the lazy import',
    js.some((c) => c.includes('__webpack_require__.f.miniCss')) ? '' : 'no CSS loading runtime',
  ].filter(Boolean);
  if (problems.length > 0) throw new Error(`${out}: ./Styled.isolate has ${problems.join(', ')}`);
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
};

/** Serves `dist` on its own origin, with CORS and `isoloop()`'s dev headers; resolves to the origin. */
async function serve(): Promise<{ url: string; close: () => Promise<void> }> {
  const dev = headersFor({});
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
    res.setHeader('Access-Control-Allow-Origin', '*');
    // What `isoloop()` sends on a remote's dev and preview servers, its
    // Content-Security-Policy among them: the isolates load the remotes
    // under it, as the guide says they can.
    for (const [name, value] of Object.entries(dev)) res.setHeader(name, value);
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
  await rsbuildRemote('rsbuild', true, sharings.singleton, rsbuildExposes);
  await checkStyled(`${dist}rsbuild/`);
  await viteRemote('viteNs', sharings.plain);
  await rsbuildRemote('rsbuildNs', true, sharings.plain);
  await viteRemote('viteVersion', sharings.versioned);
  await rsbuildRemote('rsbuildVersion', true, sharings.versioned, lateExposes);
  await rsbuildRemote('rsbuildVar', false);
  await viteRemote('viteNone', sharings.none);
  await rsbuildRemote('rsbuildNone', true, sharings.none);
  // Two remotes built with one name, by mistake.
  await viteRemote('viteTwin', sharings.plain, { as: 'viteVersion' });
  await rsbuildRemote('rsbuildTwin', true, sharings.plain, exposes, { as: 'rsbuildVersion' });
  const server = await serve();
  // They have the inner remote's URL in their build, so the server comes first.
  const inner = `${server.url}rsbuildVersion/remoteEntry.js`;
  await viteRemote('viteOuter', sharings.plain, { inner });
  await rsbuildRemote('rsbuildOuter', true, sharings.plain, outerExposes, { inner });
  const late = { inner, shareStrategy: 'loaded-first' } as const;
  await viteRemote('viteOuterLate', sharings.plain, late);
  await rsbuildRemote('rsbuildOuterLate', true, sharings.plain, outerExposes, late);
  // It shares nothing, so its runtime hasn't touched the share scope when it opens the other.
  await viteRemote('viteOpens', 'nothing', {
    inner: `${server.url}viteVersion/remoteEntry.js`,
    shareStrategy: 'loaded-first',
  });
  project.provide('remotes', server.url);
  return server.close;
}
