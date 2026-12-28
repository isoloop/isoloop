// The isolates' clocks when the page itself stalls (ADR 0001): a page that
// ran nothing for a while heard no heartbeats, which says nothing about its
// isolates. The clock is moved by hand, so a stall is one jump with a single
// supervision check after it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { holdClock, standInWorkers } from '../__fixtures__/sleep-workers';
import { createKernel, type Kernel } from '../index';

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const BLOCKED_MS = 400;
const KILL_MS = 10_000;

/** An isolate that is running and never sends a heartbeat. */
function silentIsolate() {
  const workers = standInWorkers();
  const clock = holdClock();
  const kernel = createKernel({
    workers: { isolateBootstrap: 'unused.js' },
    heartbeat: { blockedAfterMs: BLOCKED_MS, killAfterMs: KILL_MS },
    routing: false,
  });
  kernels.push(kernel);
  const events: string[] = [];
  kernel.on('isolate:state', (e) => events.push(e.state));
  kernel.on('isolate:crash', (e) => events.push(`crash: ${e.reason}`));
  kernel.spawn({ id: 'A', src: 'unused.js' });
  workers.last('A').ready();
  expect(events).toEqual(['loading', 'running']);
  events.length = 0;
  return { events, ...clock };
}

describe('a page that stalls', () => {
  it("counts the stall as the host's lag before it judges a blocked isolate", () => {
    const { events, forward, check } = silentIsolate();
    forward(BLOCKED_MS + 100);
    check();
    expect(events).toEqual(['blocked']);
    // Longer than the kill limit, and well under three times it, where an
    // isolate is killed whatever the lag.
    forward(KILL_MS + 2000);
    check();
    expect(events).toEqual(['blocked']);
    // The time in which the page runs does count, so it's killed in the end.
    for (let ms = 0; ms < KILL_MS; ms += 50) {
      forward(50);
      check();
    }
    expect(events.slice(0, 3)).toEqual(['blocked', 'crashed', 'crash: unresponsive']);
  });

  it("restarts the isolates' clocks on the page's `resume` event", () => {
    const { events, forward, check } = silentIsolate();
    // Each time: a page can be frozen more than once.
    for (let i = 0; i < 2; i++) {
      forward(BLOCKED_MS * 5);
      document.dispatchEvent(new Event('resume'));
      check();
      expect(events).toEqual([]);
    }
    // Without the event, the same silence blocks it.
    forward(BLOCKED_MS * 5);
    check();
    expect(events).toEqual(['blocked']);
  });
});
