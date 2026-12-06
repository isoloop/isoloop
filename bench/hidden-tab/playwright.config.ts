import { defineConfig, devices } from '@playwright/test';

// The hidden-tab page's smoke test (bench/hidden-tab/README.md), Chromium only.
// Run with `pnpm hidden-tab:smoke`; never part of `pnpm e2e` or CI.
export default defineConfig({
  testDir: '.',
  testMatch: 'hidden-tab.spec.ts',
  reporter: 'list',
  workers: 1,
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command:
      'vite build --config vite.config.ts && vite preview --config vite.config.ts --port 4813 --strictPort',
    url: 'http://localhost:4813/',
    reuseExistingServer: !process.env['CI'],
    timeout: 60_000,
  },
});
