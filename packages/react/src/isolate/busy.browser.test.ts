/*
 * Busy time for React members in a pool (ADR 0017): React's scheduler is
 * shared by the pool's members, and its tasks are billed to the members
 * whose roots committed in them, through the devtools hook the runtime
 * installs and the container the adapter claims.
 */
import { afterEach, expect, it } from 'vitest';
import { busyWorker, stopBusyWorkers } from '../__fixtures__/busy-worker';

afterEach(() => {
  stopBusyWorkers();
});

// Counted in renders, not milliseconds (#623): a loaded machine stretches the
// intervals, so a fixed duration held fewer renders and billed less. The
// limit only bounds a hang.
it(
  "bills a heavy React member's renders to it, not its light neighbour",
  { timeout: 30_000 },
  async () => {
    const w = busyWorker(
      new Worker(new URL('../__fixtures__/busy-bootstrap.worker.ts', import.meta.url), {
        type: 'module',
      }),
      new URL('../__fixtures__/busy-member.tsx', import.meta.url).href,
      [
        // Its renders change nothing in the DOM: only the commit hook names it.
        { name: 'heavy', config: { burnMs: 3, everyMs: 23, tick: 'heavy', quiet: true } },
        // No tick: posting one costs time too, which would be billed to it.
        { name: 'light', config: { burnMs: 0, everyMs: 17 } },
      ],
    );
    await w.settle();
    const sums = await w.sumOver('heavy', 65);
    const heavy = sums.get('heavy') ?? 0;
    const light = sums.get('light') ?? 0;
    // 65 renders of at least 3 ms each, the spin's own clock. A task that
    // renders both (when their updates land together, more often on a loaded
    // machine) splits equally (packages/runtime/src/pools/busy.ts), so heavy is
    // billed at least half of each: 97 ms or more, whatever the load.
    expect(heavy).toBeGreaterThan(60);
    expect(light).toBeLessThan(heavy / 2);
  },
);
