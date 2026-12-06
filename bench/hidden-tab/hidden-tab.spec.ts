import { expect, test } from '@playwright/test';

test('records flow, and a hidden stretch adds a row', async ({ page }) => {
  await page.goto('http://localhost:4813/');
  await expect(page.locator('body[data-ready]')).toBeAttached();
  await expect
    .poll(async () => Number(await page.evaluate(() => document.body.dataset['records'])), {
      timeout: 15_000,
    })
    .toBeGreaterThan(100);
  await expect(page.locator('#rate')).toHaveText(/^(8\d|9\d|1\d\d)$/);
  await expect(page.locator('#gap')).toContainText(' ms');
  await expect(page.locator('#meta')).toContainText('isoloop ');

  // Headless Chromium has no way to hide a page, so this tells the page it was hidden: it
  // tests the page's log, not the browser's timers. The real check is by hand (README).
  await page.evaluate(() => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- runs in the page
    const set = (state: string) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    set('hidden');
    setTimeout(() => set('visible'), 2500);
  });
  await expect(page.locator('#log')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#rows tr')).toHaveCount(1);
  await expect(page.locator('#rows tr td').nth(5)).toContainText(' of ');
});
