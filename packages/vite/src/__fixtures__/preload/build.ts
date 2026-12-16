// Builds the fixture app in ./app with `isoloop()`, as an app's own build
// would, and serves its output from an origin of its own, with CORS, so the
// browser suite can spawn the built isolates: `inject('preloadApp')` is that
// origin. It also serves the app's source from a Vite dev server
// (`inject('preloadDev')`). Its isolates make lazy `import()`s whose chunks have imports or CSS
// of their own, so Vite adds its preload helper to them. Vitest runs this as
// the `vite-browser` project's global setup; the build tests
// (plugins/preload.test.ts) call `buildApp` directly.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createServer as createViteServer, defaultClientConditions } from 'vite';
import type { TestProject } from 'vitest/node';
import { frameworkPlugins } from '../../../../../frameworks.config';
import { isoloop } from '../../index';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The origin the built fixture app is served from, ending in `/`. */
    preloadApp: string;
    /** The origin a Vite dev server serves the fixture app's source from, ending in `/`. */
    preloadDev: string;
  }
}

const root = fileURLToPath(new URL('./app', import.meta.url));

/** The fixture app's isolates, by name, as `isoloop-manifest.json` lists them. */
export const ISOLATES: Readonly<Record<string, string>> = {
  imports: 'iso/imports.ts',
  styled: 'iso/styled.ts',
  'static-css': 'iso/static-css.ts',
  'inline-css': 'iso/inline-css.ts',
  headless: 'iso/headless.ts',
  remote: 'iso/remote.ts',
  'mf-loader': 'mf-loader.ts',
};

/** Builds the fixture app into `outDir`. */
export async function buildApp(outDir: string, minify = false): Promise<void> {
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [...isoloop({ isolates: ISOLATES }), ...frameworkPlugins('preact', 11)],
    resolve: { conditions: ['@isoloop/source', ...defaultClientConditions] },
    build: { outDir, emptyOutDir: true, minify },
  });
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.json': 'application/json',
};

/** Vitest's global setup: builds the app and serves it. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const dist = await mkdtemp(join(tmpdir(), 'isoloop-vite-preload-'));
  await buildApp(dist);
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
    res.setHeader('Access-Control-Allow-Origin', '*');
    readFile(join(dist, path.replace(/^[/\\]+/, ''))).then(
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
  project.provide('preloadApp', `http://127.0.0.1:${port}/`);
  // The same app's source under `vite dev`, on a dev server of its own, as a
  // remote's dev server is to the page that spawns its isolates.
  const dev = await createViteServer({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [...isoloop({ csp: false }), ...frameworkPlugins('preact', 11)],
    resolve: { conditions: ['@isoloop/source', ...defaultClientConditions] },
    // No file watcher: the tests only read the source.
    server: { port: 0, host: '127.0.0.1', cors: true, watch: null },
  });
  await dev.listen();
  const devAddress: string | AddressInfo | null | undefined = dev.httpServer?.address();
  const devPort = typeof devAddress === 'object' && devAddress !== null ? devAddress.port : 0;
  project.provide('preloadDev', `http://127.0.0.1:${devPort}/`);
  return async () => {
    await dev.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(dist, { recursive: true, force: true });
  };
}
