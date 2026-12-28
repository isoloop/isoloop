/// <reference lib="dom" />
/*
 * The kernel's own work on the main thread, in operations per second: what it
 * measures and how is in README.md. Every round runs each case once, on a
 * fresh page, starting one case later than the round before. Report only.
 */
import { expect, test, type Page } from '@playwright/test';
import { markedResult, ROUNDS, updateResult } from './result.ts';

const PAGE = 'http://localhost:4815/';
/**
 * A case, with opening its page, may take this long. It's the only limit: the
 * engine has none (playwright.config.ts), so a case that hangs costs its own
 * figure and this much time in each round, and no other figure.
 */
const CASE_MS = Number(process.env['BENCH_CASE_MS'] || '90000');

// Without this, a run whose main process was killed would go on in here.
process.once('disconnect', () => process.exit(1));

const median = (xs: readonly number[]): number => {
  const s = [...xs];
  s.sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};
const show = (n: number): string => Math.round(n).toLocaleString('en');

/** Rejects when `job` takes longer than `ms`. The page can't do it: a busy page runs no timers. */
async function within<T>(ms: number, job: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`took longer than ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([job, late]);
  } finally {
    clearTimeout(timer);
  }
}

// `window.hostBench` is declared by the page (app/main.ts).
async function open(page: Page): Promise<string[]> {
  await page.goto(PAGE);
  await expect(page.locator('body[data-ready="true"]')).toBeAttached();
  return page.evaluate(() => window.hostBench.cases);
}

test('host bench', async ({ context, browser }, info) => {
  expect(ROUNDS).toBeGreaterThan(0);
  const engine = info.project.name;
  const result = { ...markedResult(engine), version: browser.version() };
  let page = await within(CASE_MS, context.newPage());
  const cases = await within(CASE_MS, open(page));
  const rounds = new Map<string, number[]>();
  /** The rounds in which each case failed. */
  const failures = new Map<string, number>();
  const save = (last: boolean): void => {
    result.finished = last && result.failed.length === 0;
    result.metrics = [...rounds].map(([metric, values]) => ({
      metric,
      perSecond: median(values),
      rounds: values,
    }));
    updateResult(result);
  };
  const measure = async (name: string): Promise<[string, number][]> => {
    await open(page);
    const figures = await page.evaluate((n) => window.hostBench.run(n), name);
    for (const [metric, value] of Object.entries(figures))
      if (!(Number.isFinite(value) && value > 0)) throw new Error(`${metric}: ${value}`);
    return Object.entries(figures);
  };
  /* oxlint-disable no-await-in-loop -- one case at a time, alone on the page */
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < cases.length; i++) {
      const name = cases[(round + i) % cases.length] ?? '';
      try {
        for (const [metric, value] of await within(CASE_MS, measure(name)))
          rounds.set(metric, [...(rounds.get(metric) ?? []), value]);
      } catch (e) {
        failures.set(name, (failures.get(name) ?? 0) + 1);
        result.failed.push(`${name}, round ${round + 1}: ${String(e)}`);
        save(false);
        // The old page may have crashed or hang, so the next case gets another.
        // A page that hangs may never close: don't wait for it.
        void page.close().catch(() => {});
        page = await within(CASE_MS, context.newPage());
      }
    }
    save(round === ROUNDS - 1);
  }
  /* oxlint-enable no-await-in-loop */
  for (const m of result.metrics) {
    const few = m.rounds.length < ROUNDS ? `  ${m.rounds.length} of ${ROUNDS} rounds` : '';
    console.log(
      `${engine} ${m.metric.padEnd(42)} ${show(m.perSecond).padStart(10)}/s  (${show(Math.min(...m.rounds))} to ${show(Math.max(...m.rounds))})${few}`,
    );
  }
  for (const [name, n] of failures)
    if (n === ROUNDS) console.log(`${engine} no figure from "${name}": it failed in every round`);
  expect(result.failed).toEqual([]);
});
