/// <reference lib="dom" />
/*
 * The kernel's own work on the main thread, in operations per second: what it
 * measures and how is in README.md. Every round runs each case once, on a
 * fresh page, starting one case later than the round before. Report only.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const PAGE = 'http://localhost:4815/';
const ROUNDS = Number(process.env['BENCH_ROUNDS'] ?? '5');
/** Which build a run measured, for comparing two. */
const VARIANT = process.env['BENCH_VARIANT'] || 'main';

const median = (xs: readonly number[]): number => {
  const s = [...xs];
  s.sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};
const show = (n: number): string => Math.round(n).toLocaleString('en');

test('host bench', async ({ page, browser }, info) => {
  expect(ROUNDS).toBeGreaterThan(0);
  // `window.hostBench` is declared by the page (app/main.ts).
  const open = async (): Promise<string[]> => {
    await page.goto(PAGE);
    await expect(page.locator('body[data-ready="true"]')).toBeAttached();
    return page.evaluate(() => window.hostBench.cases);
  };
  const cases = await open();
  const rounds = new Map<string, number[]>();
  /** A case that fails costs its own figure for that round, and the run fails at the end. */
  const failed: string[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < cases.length; i++) {
      const name = cases[(round + i) % cases.length] ?? '';
      /* oxlint-disable no-await-in-loop -- one case at a time, alone on the page */
      await open();
      const figures = await page
        .evaluate((n) => window.hostBench.run(n), name)
        .catch((e: unknown) => {
          failed.push(`${name}, round ${round + 1}: ${String(e)}`);
          return {};
        });
      /* oxlint-enable no-await-in-loop */
      for (const [metric, value] of Object.entries(figures)) {
        if (!(Number.isFinite(value) && value > 0)) {
          failed.push(`${metric}, round ${round + 1}: ${value}`);
          continue;
        }
        rounds.set(metric, [...(rounds.get(metric) ?? []), value]);
      }
    }
  }
  const engine = info.project.name;
  const metrics = [...rounds].map(([metric, values]) => ({
    metric,
    perSecond: median(values),
    rounds: values,
  }));
  for (const m of metrics)
    console.log(
      `${engine} ${m.metric.padEnd(42)} ${show(m.perSecond).padStart(10)}/s  (${show(Math.min(...m.rounds))} to ${show(Math.max(...m.rounds))})`,
    );
  await mkdir('bench-results', { recursive: true });
  await writeFile(
    `bench-results/host-${VARIANT}-${engine}.json`,
    `${JSON.stringify({ variant: VARIANT, engine, version: browser.version(), rounds: ROUNDS, failed, metrics }, null, 2)}\n`,
  );
  expect(failed).toEqual([]);
});
