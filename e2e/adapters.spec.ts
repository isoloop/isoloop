/// <reference lib="dom" />
import { expect, test, type Page } from '@playwright/test';
import { HARNESS, ISOLATES_CORS } from './servers';

// The adapter conformance suite (M3a task 13, the epic's done-criterion): one
// fixture app per adapter and major (e2e/isolates/adapters, built by
// e2e/build-adapters.ts), through the same checks on the harness page. Each
// runs on its own worker and again as a member of a visual pool next to a
// second instance (M2d, ADR 0015).

const MAJORS = [
  ['preact', 10],
  ['preact', 11],
  ['react', 18],
  ['react', 19],
] as const;

const el = (page: Page, cls: string) => page.locator(`section[data-id="F"] iso-surface .${cls}`);

async function setup(page: Page, src: string, pooled: boolean): Promise<void> {
  await page.goto(HARNESS);
  await expect(page.locator('body[data-ready]')).toBeAttached();
  await page.evaluate(
    async ({ base, src: file, inPool }) => {
      const kernel = await window.harness.createBusKernel(new URL('contracts.js', base).href, {
        heartbeat: { blockedAfterMs: 5000 },
      });
      window.kernel = kernel;
      // In a pool, a sibling of the same app shares F's worker and document.
      for (const id of inPool ? ['F', 'G'] : ['F']) {
        const surface = document.createElement('section');
        surface.dataset['id'] = id;
        document.getElementById('root')?.append(surface);
        kernel.spawn({
          id,
          src: new URL(file, base).href,
          surface,
          grants: { publish: ['notes.v1'], subscribe: ['notes.v1', 'feed.v1'], navigate: true },
          ...(inPool ? { pool: 'p' } : {}),
        });
      }
    },
    { base: ISOLATES_CORS, src, inPool: pooled },
  );
}

for (const [fw, major] of MAJORS)
  for (const pooled of [false, true]) {
    test.describe(`${fw} ${major}${pooled ? ', in a visual pool' : ''}`, () => {
      test.beforeEach(async ({ page }) => {
        await setup(page, `adapter-${fw}-${major}.js`, pooled);
        await expect(el(page, 'fw')).toHaveText(new RegExp(`^${fw} ${major}\\.`));
      });

      test('renders, and events round-trip through the bus', async ({ page }) => {
        await expect(el(page, 'count')).toHaveText('0');
        await el(page, 'inc').click();
        await expect(el(page, 'count')).toHaveText('1');
        await el(page, 'inc').click();
        await expect(el(page, 'count')).toHaveText('2');
      });

      test('two components read one topic; one unmounting leaves the other updating', async ({
        page,
      }) => {
        await el(page, 'inc').click();
        await expect(el(page, 'count')).toHaveText('1');
        await expect(el(page, 'mirror')).toHaveText('1');
        await el(page, 'unmirror').click();
        await expect(el(page, 'mirror')).toHaveCount(0);
        await el(page, 'inc').click();
        await expect(el(page, 'count')).toHaveText('2');
      });

      test('watchers: the null key, one key and every key, from three components', async ({
        page,
      }) => {
        await expect(el(page, 'watched')).toHaveText('none');
        await expect(el(page, 'key-a')).toHaveText('none');
        await el(page, 'inc').click();
        await expect(el(page, 'count')).toHaveText('1');
        await expect(el(page, 'watched')).toHaveText('1');
        await expect(el(page, 'key-a')).toHaveText('none');
        await el(page, 'mark').click();
        await expect(el(page, 'key-a')).toHaveText('1');
        await expect(el(page, 'watched-all')).toHaveText('-=1,a=1');
        await el(page, 'inc').click();
        await expect(el(page, 'watched')).toHaveText('2');
        await expect(el(page, 'watched-all')).toHaveText('-=2,a=1');
      });

      test('a burst of records reaches useWatch at about one view per frame (web#352)', async ({
        page,
      }) => {
        await expect(el(page, 'paced')).toHaveText('none');
        const N = 300;
        // Records spaced by a macrotask each, faster than frames: a watcher
        // conflates them, so it should render about once per frame, not once
        // per record. Page frames are only reported: useWatch settles views on
        // its worker's frames, which the fixture counts, and those keep their
        // rate when the page's main thread is busy.
        const frames = await page.evaluate(async (n) => {
          let ticks = 0;
          let on = true;
          const tick = () => {
            ticks++;
            if (on) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          for (let i = 1; i <= n; i++) {
            // oxlint-disable-next-line no-await-in-loop -- records one at a time, spaced, by design
            await window.kernel.publish({ name: 'notes.v1' }, String(i), { key: 'p' });
            // oxlint-disable-next-line no-await-in-loop -- the spacing between records is the point
            await new Promise((r) => setTimeout(r, 1));
          }
          on = false;
          return ticks;
        }, N);
        await expect(el(page, 'paced')).toHaveText(String(N));
        // Both come from the render that showed the last value.
        const paced = el(page, 'paced');
        const renders = Number(await paced.getAttribute('data-renders'));
        const workerFrames = Number(await paced.getAttribute('data-frames'));
        const figures = `renders ${renders}, worker frames ${workerFrames}, page frames ${frames}, records ${N}`;
        test.info().annotations.push({ type: 'pacing', description: figures });
        // About one new value per worker frame from the first value to the
        // last, plus a few for the first and last views; never about one per
        // record.
        expect(renders, figures).toBeLessThanOrEqual(workerFrames + 5);
        // And not one per commit interval: a burst held to that renders a
        // handful of times over many frames (#601).
        expect(renders, figures).toBeGreaterThanOrEqual(workerFrames / 2);
      });

      test('host-owned inputs keep what the user types', async ({ page }) => {
        const text = 'typed fast';
        await el(page, 'field').pressSequentially(text, { delay: 10 });
        await expect(el(page, 'echo')).toHaveText(text.toUpperCase());
        await expect(el(page, 'field')).toHaveValue(text);
      });

      test('a crash restarts the isolate, which replays its state from the log', async ({
        page,
      }) => {
        await el(page, 'inc').click();
        await el(page, 'inc').click();
        await expect(el(page, 'count')).toHaveText('2');
        await el(page, 'crash').click();
        await expect
          .poll(() => page.evaluate(() => window.kernel.isolates().find((s) => s.id === 'F')))
          .toMatchObject({ state: 'running', restarts: 1 });
        await expect(el(page, 'count')).toHaveText('2');
        await el(page, 'inc').click();
        await expect(el(page, 'count')).toHaveText('3');
      });

      test('useTopic on its default shows what was published while the bus restarted', async ({
        page,
      }) => {
        const newest = el(page, 'newest');
        // Published until it shows: the component may still be subscribing.
        await expect(async () => {
          await page.evaluate(() => window.kernel.publish({ name: 'feed.v1' }, 1));
          await expect(newest).toHaveText('1', { timeout: 200 });
        }).toPass();
        await page.evaluate(async () => {
          const ready = new Promise<void>((resolve) =>
            window.kernel.on('bus:ready', () => resolve()),
          );
          window.kernel.debug.crashBus();
          await window.kernel.publish({ name: 'feed.v1' }, 2);
          await ready;
        });
        await expect(newest).toHaveText('2');
      });

      test('a route change reaches the component', async ({ page }) => {
        await expect(el(page, 'path')).toHaveText('/');
        await el(page, 'go').click();
        await expect(page).toHaveURL(`${HARNESS}next`);
        await expect(el(page, 'path')).toHaveText('/next');
      });
    });
  }
