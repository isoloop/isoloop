// The heartbeat clocks when the page itself stalls, is frozen or is hidden
// (ADR 0001): a page that ran nothing for a while heard no heartbeats, which
// says nothing about its isolates or its bus. The clock is moved by hand, so a
// stall is one jump with a supervision check after it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { holdClock, standInWorkers } from '../__fixtures__/sleep-workers';
import { createKernel, type Kernel } from '../index';

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const BLOCKED_MS = 400;
/** The limit for a silent worker, and for one that doesn't get ready. */
const KILL_MS = 10_000;
/** More than three times the limit, where a worker is judged whatever the lag. */
const FROZEN_MS = 4 * KILL_MS;

/** A bus and four isolates, none of which sends a heartbeat; `starting` isn't ready either. */
function silentPage() {
  const workers = standInWorkers();
  const clock = holdClock();
  const kernel = createKernel({
    contracts: { url: 'about:blank', list },
    workers: { isolateBootstrap: 'unused.js', bus: 'unused.js' },
    heartbeat: { blockedAfterMs: BLOCKED_MS, killAfterMs: KILL_MS, readyTimeoutMs: KILL_MS },
    routing: false,
  });
  kernels.push(kernel);
  workers.last('isoloop-bus').ready();
  const surface = document.createElement('div');
  document.body.append(surface);
  kernel.spawn({ id: 'headless 1', src: 'unused.js' });
  kernel.spawn({ id: 'visual', src: 'unused.js', surface });
  kernel.spawn({ id: 'headless 2', src: 'unused.js' });
  for (const id of ['headless 1', 'visual', 'headless 2']) workers.last(id).ready();
  kernel.spawn({ id: 'starting', src: 'unused.js' });
  const blocked: string[] = [];
  const crashed: string[] = [];
  kernel.on('isolate:state', (e) => {
    if (e.state === 'blocked') blocked.push(e.id);
  });
  kernel.on('isolate:crash', (e) => crashed.push(`${e.id}: ${e.reason}`));
  kernel.on('bus:crash', (e) => crashed.push(`bus: ${e.reason}`));
  return { blocked, crashed, ...clock };
}

const RUNNING = ['headless 1', 'visual', 'headless 2'];
const ALL_CRASHED = [
  'bus: unresponsive',
  'headless 1: unresponsive',
  'visual: unresponsive',
  'headless 2: unresponsive',
  'starting: ready_timeout',
];

describe('a page that stalls', () => {
  it("counts the stall as the host's lag before it judges the bus and the isolates", () => {
    const { blocked, crashed, forward, check } = silentPage();
    forward(BLOCKED_MS + 100);
    check();
    expect(blocked).toEqual(RUNNING);
    // Longer than the limit, and well under three times it.
    forward(KILL_MS + 2000);
    check();
    expect(crashed).toEqual([]);
    // The time in which the page runs does count, so they crash in the end.
    for (let ms = 0; ms < KILL_MS; ms += 50) {
      forward(50);
      check();
    }
    expect(crashed).toEqual(ALL_CRASHED);
  });

  it("restarts every clock, the bus's and the isolates', on the page's `resume` event", () => {
    const { blocked, crashed, forward, check } = silentPage();
    // Each time: a page can be frozen more than once.
    for (let i = 0; i < 2; i++) {
      forward(FROZEN_MS);
      document.dispatchEvent(new Event('resume'));
      // Twice: the first check would only find a silent worker blocked.
      check();
      check();
      expect([blocked, crashed]).toEqual([[], []]);
    }
    // Those already blocked when the page froze are spared too.
    forward(BLOCKED_MS + 100);
    check();
    expect(blocked).toEqual(RUNNING);
    forward(FROZEN_MS);
    document.dispatchEvent(new Event('resume'));
    check();
    check();
    expect(crashed).toEqual([]);
    // Without the event, the same silence crashes them all.
    forward(FROZEN_MS);
    check();
    check();
    expect(new Set(crashed)).toEqual(new Set(ALL_CRASHED));
  });

  it('judges nothing while the page is hidden, and restarts every clock when it is shown', () => {
    const { blocked, crashed, forward, check } = silentPage();
    const hidden = vi.spyOn(document, 'hidden', 'get');
    const turn = (to: boolean) => {
      hidden.mockReturnValue(to);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    for (let i = 0; i < 2; i++) {
      turn(true);
      forward(FROZEN_MS);
      check();
      check();
      expect([blocked, crashed]).toEqual([[], []]);
      turn(false);
      check();
      check();
      expect([blocked, crashed]).toEqual([[], []]);
    }
    // Shown, they are judged again.
    forward(FROZEN_MS);
    check();
    check();
    expect(new Set(crashed)).toEqual(new Set(ALL_CRASHED));
  });
});
