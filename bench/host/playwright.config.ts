import { defineConfig, devices } from '@playwright/test';

// The host bench (bench/host/README.md). Chromium only; BENCH_ENGINES=all adds
// Firefox and WebKit. Run with `pnpm bench:host`; never part of `pnpm e2e`.
export default defineConfig({
  testDir: '.',
  testMatch: 'host.spec.ts',
  reporter: [['list'], ['./result.ts']],
  workers: 1,
  // host.spec.ts limits each case instead.
  timeout: 0,
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(process.env['BENCH_ENGINES'] === 'all'
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
          { name: 'webkit', use: { ...devices['Desktop Safari'] } },
        ]
      : []),
  ],
  // Playwright runs it in this directory.
  webServer: {
    command:
      'vite build --config vite.config.ts && vite preview --config vite.config.ts --port 4815 --strictPort',
    url: 'http://localhost:4815/',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
