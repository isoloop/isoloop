import { afterEach, beforeEach, vi } from 'vitest';
import { SimKernel } from './sim';
import { balance } from '../src/balancer/balancer';
import type { BalancerOf, BalancerOptions, MoveEvent, Placement } from '../src/balancer/types';

export let sim: SimKernel;
export let balancer: BalancerOf;
export let moves: MoveEvent[];

export const start = (opts: BalancerOptions = {}, sim_: SimKernel = new SimKernel()): void => {
  sim = sim_;
  balancer = balance(sim, { maxWorkers: 10, ...opts });
  moves = [];
  balancer.on('move', (e) => moves.push(e));
};

export const wait = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

export const where = (id: string): Placement | undefined =>
  balancer.placements().find((p) => p.id === id);

/** Two long tasks from `id` a second apart: a first spike is only noted, a second quarantines (M3i). */
export const spikeTwice = async (id: string, ms = 300): Promise<void> => {
  sim.burst(id, ms);
  await wait(1_000);
  sim.burst(id, ms);
  await wait(300);
};

/** Reports `backlog(id)` for every id once a second, until the returned function is called. */
export const reporting = (ids: string[], backlog: (id: string) => number): (() => void) => {
  const iv = setInterval(() => {
    for (const id of ids) balancer.report(id, { backlog: backlog(id) });
  }, 1_000);
  return () => clearInterval(iv);
};

/** Fake timers around each test, and the balancer and the kernel disposed after it. Call once per file. */
export const useSim = (): void => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'],
    });
  });

  afterEach(() => {
    balancer.dispose();
    sim.dispose();
    vi.useRealTimers();
  });
};
