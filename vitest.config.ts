import { fileURLToPath } from 'node:url';
import { playwright } from '@vitest/browser-playwright';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';
import { frameworkPlugins, jsxFor } from './frameworks.config.ts';

// Cross-package imports resolve to src through the @isoloop/source condition
// (ADR 0009, rule 3), so tests never need a build first.
const source = '@isoloop/source';

// `*.browser.test.ts` in a Node package runs in Chromium instead, under
// `<name>-browser` (the bus worker in a real Worker, for example).
const node = (name: string) => ({
  test: {
    name,
    include: [`packages/${name}/src/**/*.test.ts`],
    exclude: ['**/*.browser.test.ts'],
    environment: 'node',
  },
});

const ENGINES = ['chromium', 'firefox', 'webkit'] as const;
type Engine = (typeof ENGINES)[number];

// Two switches for running the browser projects by hand, off unless set
// (CONTRIBUTING.md). ISOLOOP_ENGINES names the engines every browser project
// runs in, instead of its own: `firefox`, or `firefox,webkit`.
const named = process.env.ISOLOOP_ENGINES?.split(',');
const isEngine = (name: string): name is Engine => ENGINES.some((e) => e === name);
const chosen = named?.filter(isEngine);
if (named?.length !== chosen?.length)
  throw new Error(`ISOLOOP_ENGINES takes ${ENGINES.join(', ')}, separated by commas`);

// ISOLOOP_LONG_WAITS=1 gives waits and tests that set no limit of their own more
// time before they give up.
const waits = process.env.ISOLOOP_LONG_WAITS ?? '0';
if (waits !== '0' && waits !== '1') throw new Error('ISOLOOP_LONG_WAITS takes 1 (on) or 0 (off)');
const longWaits =
  waits === '1'
    ? {
        setupFiles: [fileURLToPath(new URL('scripts/test/long-waits.ts', import.meta.url))],
        testTimeout: 60_000,
        expect: { poll: { timeout: 10_000 } },
      }
    : {};

const browser = (
  name: string,
  include = `packages/${name}/src/**/*.test.ts`,
  engines: Engine[] = ['chromium'],
) => ({
  test: {
    name,
    include: [include],
    ...longWaits,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: (chosen ?? engines).map((engine) => ({ browser: engine })),
    },
  },
});

// The adapters run their tests once per supported framework major (ADR 0010).
// Each project resolves the framework to that major (frameworks.config.ts).
// `major` is provided to the tests, so a wrong alias fails CI.
// `pnpm dom:usage` sets ISOLOOP_DOM_USAGE=write: the DOM usage checks rewrite
// packages/dom/usage instead of comparing with it (M3a task 2).
const writeUsage = process.env.ISOLOOP_DOM_USAGE === 'write';

const preact = (major: 10 | 11) => ({
  plugins: frameworkPlugins('preact', major),
  // Served as is (it's ESM): discovered mid-run, Vite would re-optimize and
  // reload, and a worker that already loaded the old copy got a second Preact.
  optimizeDeps: { exclude: [`preact${major}`] },
  oxc: jsxFor('preact'),
  test: {
    ...browser(`preact-${major}`, 'packages/preact/src/**/*.test.{ts,tsx}').test,
    provide: { major, writeUsage },
  },
});

const react = (major: 18 | 19) => {
  return {
    plugins: frameworkPlugins('react', major),
    // React is CommonJS, so it has to be optimized; listed up front, because
    // discovered mid-run Vite re-optimizes and reloads, and a worker that
    // already loaded the old copy gets a second React.
    optimizeDeps: { entries: ['packages/react/src/**/*.{ts,tsx}'] },
    oxc: jsxFor('react'),
    test: {
      ...browser(`react-${major}`, 'packages/react/src/**/*.test.{ts,tsx}').test,
      provide: { major, writeUsage },
    },
  };
};

export default defineConfig({
  resolve: { conditions: [source, ...defaultClientConditions] },
  ssr: { resolve: { conditions: [source, ...defaultServerConditions] } },
  test: {
    projects: [
      node('protocol'),
      // The host's pure modules decide without a page, and so do their tests.
      {
        test: {
          name: 'host-node',
          include: ['packages/host/src/**/*.node.test.ts'],
          environment: 'node',
        },
      },
      node('codec'),
      node('bus'),
      node('balancer'),
      node('vite'),
      node('cli'),
      node('webmcp'),
      // The CI scripts' logic (scripts/ci), and the bundle guard's (bench/bundle-size), the benchmark gate's (bench/gate).
      {
        test: {
          name: 'scripts',
          include: [
            'scripts/**/*.test.ts',
            'bench/bundle-size/**/*.test.ts',
            'bench/gate/**/*.test.ts',
          ],
          environment: 'node',
        },
      },
      // The core diagrams' drift test (docs/diagrams/README.md).
      {
        test: {
          name: 'diagrams',
          include: ['docs/diagrams/**/*.test.ts'],
          environment: 'node',
        },
      },
      // OPFS differs by engine (M2b), so the bus worker's tests run in all three.
      browser('bus-browser', 'packages/bus/src/**/*.browser.test.ts', [
        'chromium',
        'firefox',
        'webkit',
      ]),
      browser('dom'),
      { test: { ...browser('host').test, exclude: ['**/*.node.test.ts'] } },
      browser('balancer-browser', 'packages/balancer/src/**/*.browser.test.ts'),
      // Isolates built by @isoloop/vite, with lazy imports (#634): the fixture
      // app is built and served by the project's global setup, and workers
      // differ by engine, so it runs in all three.
      {
        test: {
          ...browser('vite-browser', 'packages/vite/src/**/*.browser.test.ts', [
            'chromium',
            'firefox',
            'webkit',
          ]).test,
          globalSetup: ['packages/vite/src/__fixtures__/preload/build.ts'],
        },
      },
      browser('runtime'),
      // Module Federation remotes in workers differ by engine (the first M9
      // spike), so @isoloop/federation's suite runs in all three, against
      // remotes its global setup builds (ADR 0027, point 9).
      {
        test: {
          ...browser('federation', 'packages/federation/src/**/*.test.ts', [
            'chromium',
            'firefox',
            'webkit',
          ]).test,
          globalSetup: ['packages/federation/src/__fixtures__/remotes/build.ts'],
        },
      },
      preact(10),
      preact(11),
      react(18),
      react(19),
      // The devtools panel is a Preact isolate; it bundles Preact 11.
      {
        plugins: frameworkPlugins('preact', 11),
        optimizeDeps: { exclude: ['preact11'] },
        oxc: jsxFor('preact'),
        test: browser('devtools', 'packages/devtools/src/**/*.test.{ts,tsx}').test,
      },
    ],
  },
});
