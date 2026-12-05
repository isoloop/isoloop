/* oxlint-disable typescript/no-unsafe-type-assertion -- Chromium's trace JSON, the engine names in ENGINES and the apps' window.kernel */
/*
 * Bus figures for M10 Bus pacing task 5 (docs/plans/m10-bus-pacing.md):
 * plant at 5 kHz and markets at size normal, both `isoloop:matched`, on the
 * build this probe is served from.
 *
 * Per app and engine, in a fresh browser: load the page, wait for first data
 * and WARM_MS, then for WINDOW_MS collect every `bus:metrics` the kernel
 * emits (once a second). On Chromium, a second window of the same length
 * records a trace and counts the renderer's port-message events, the count
 * plant-cpu.md used (`MessagePort::Accept`), which works on both builds; the
 * per-port counts by type exist only where the bus reports them (0.3.0 on).
 *
 * Runs from an app folder in isoloop/web, with that checkout's Playwright,
 * against `vite preview` servers on PLANT and MARKETS:
 *   ENGINES=chromium,firefox,webkit OUT=results/before-r1 node probe.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, firefox, webkit, type Browser, type Page } from '@playwright/test';

const PLANT = process.env['PLANT'] ?? 'http://localhost:4792';
const MARKETS = process.env['MARKETS'] ?? 'http://localhost:4791';
const ENGINES = (process.env['ENGINES'] ?? 'chromium,firefox,webkit').split(',');
const WARM_MS = Number(process.env['WARM_MS'] ?? 15_000);
const WINDOW_MS = Number(process.env['WINDOW_MS'] ?? 10_000);
const OUT = process.env['OUT'] ?? 'pacing-results';

const APPS = [
  { app: 'plant', url: `${PLANT}/isoloop/?rate=5&seed=7&placement=matched` },
  { app: 'markets', url: `${MARKETS}/isoloop/?size=normal&speed=1&seed=7&placement=matched` },
] as const;

const LAUNCH = { chromium, firefox, webkit } as const;

/** Trace categories with the renderer's messaging events, as plant-cpu.md's probe. */
const CATEGORIES = [
  '-*',
  '__metadata',
  'toplevel',
  'blink',
  'blink.worker',
  'devtools.timeline',
  'ipc',
  'mojom',
];
const MESSAGING = /MessagePort|PostMessage|postMessage|MessageEvent|SimpleWatcher/;

type Trace = { traceEvents?: { name: string; ph: string; pid: number; ts: number }[] };

/** Renderer process ids, from CDP. */
async function rendererPids(browser: Browser): Promise<Set<number>> {
  const cdp = await browser.newBrowserCDPSession();
  try {
    const info: { processInfo: { id: number; type: string }[] } = await cdp.send(
      'SystemInfo.getProcessInfo',
    );
    return new Set(info.processInfo.filter((p) => p.type === 'renderer').map((p) => p.id));
  } finally {
    await cdp.detach();
  }
}

/** Port-message trace events per second in the renderer, by event name. */
async function messagingPerSec(browser: Browser, page: Page): Promise<Record<string, number>> {
  const pids = await rendererPids(browser);
  await browser.startTracing(page, { categories: CATEGORIES, screenshots: false });
  await page.waitForTimeout(WINDOW_MS);
  const buf = await browser.stopTracing();
  const trace = JSON.parse(buf.toString()) as Trace;
  const counts: Record<string, number> = {};
  let first = Infinity;
  let last = -Infinity;
  for (const e of trace.traceEvents ?? []) {
    if (!pids.has(e.pid) || (e.ph !== 'X' && e.ph !== 'B')) continue;
    first = Math.min(first, e.ts);
    last = Math.max(last, e.ts);
    if (MESSAGING.test(e.name)) counts[e.name] = (counts[e.name] ?? 0) + 1;
  }
  const seconds = Math.max(0.001, (last - first) / 1e6);
  return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Math.round(v / seconds)]));
}

async function probe(engine: string, app: (typeof APPS)[number]): Promise<void> {
  const launch = LAUNCH[engine as keyof typeof LAUNCH];
  const browser = await launch.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    await page.goto(app.url);
    await page
      .locator('[data-metric="first-data"] dd')
      .filter({ hasText: /ms$/ })
      .waitFor({ timeout: 60_000 });
    await page.waitForTimeout(WARM_MS);
    const metrics: unknown = await page.evaluate(async (windowMs) => {
      const seen: unknown[] = [];
      const k = (
        window as unknown as { kernel: { on(e: string, f: (m: unknown) => void): () => void } }
      ).kernel;
      const off = k.on('bus:metrics', (m) => seen.push(m));
      await new Promise((r) => setTimeout(r, windowMs));
      off();
      return seen;
    }, WINDOW_MS);
    const messaging = engine === 'chromium' ? await messagingPerSec(browser, page) : null;
    mkdirSync(OUT, { recursive: true });
    writeFileSync(
      `${OUT}/${app.app}-${engine}.json`,
      `${JSON.stringify({ app: app.app, engine, url: app.url, warmMs: WARM_MS, windowMs: WINDOW_MS, metrics, messaging }, null, 1)}\n`,
    );
    const n = Array.isArray(metrics) ? metrics.length : 0;
    console.log(
      `${app.app} ${engine}: ${n} metrics samples${messaging ? `, MessagePort::Accept ${messaging['MessagePort::Accept'] ?? 0}/s` : ''}`,
    );
  } finally {
    await browser.close();
  }
}

for (const engine of ENGINES) {
  for (const app of APPS) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await probe(engine, app);
    } catch (e) {
      console.error(`${app.app} ${engine}: probe failed`, e);
      process.exitCode = 1;
    }
  }
}
