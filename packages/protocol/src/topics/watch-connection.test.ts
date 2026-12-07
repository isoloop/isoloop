import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BusToIsolate, IsolateToBus } from '../messages/bus';
import { createWatchConnection } from './watch-connection';

const INTERVAL = 50;

function setup() {
  const sent: IsolateToBus[] = [];
  const errors: unknown[] = [];
  const conn = createWatchConnection({
    intervalMs: INTERVAL,
    now: () => performance.now(),
    onError: (e) => errors.push(e),
    delivered: () => {},
  });
  conn.bind({ postMessage: (m) => sent.push(m) });
  return { conn, sent, errors };
}

const view = (vseq: number): Extract<BusToIsolate, { t: 'view' }> => ({
  v: 1,
  t: 'view',
  p: { topic: 't', vseq, values: [{ key: null, version: vseq, value: vseq }] },
});

const commits = (sent: IsolateToBus[]) => sent.filter((m) => m.t === 'commits');

describe('createWatchConnection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives each call an id and settles it on its result', async () => {
    const { conn, sent, errors } = setup();
    conn.watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    const watch = sent.find((m) => m.t === 'watch');
    expect(watch?.id).toMatch(/^w\d+$/);
    conn.receive({
      v: 1,
      t: 'result',
      re: watch?.id ?? '',
      p: { ok: false, error: { code: 'bus_unavailable', message: 'x' } },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toHaveLength(1);
  });

  it('fails calls at once while the bus is down', async () => {
    const errors: unknown[] = [];
    const conn = createWatchConnection({
      intervalMs: INTERVAL,
      now: () => 0,
      onError: (e) => errors.push(e),
      delivered: () => {},
      isDown: () => true,
    });
    conn.bind({ postMessage: () => {} });
    conn.watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toHaveLength(1);
  });

  it('sends seen on a commits of its own within one interval when nothing else does', async () => {
    const { conn, sent } = setup();
    conn.watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    conn.receive(view(1));
    await vi.advanceTimersByTimeAsync(0);
    // A first view is no burst: its seen waits for the timer.
    expect(commits(sent)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(commits(sent)).toEqual([
      { v: 1, t: 'commits', p: { offsets: [], seen: [{ topic: 't', vseq: 1 }] } },
    ]);
  });

  it('sends no extra message when a commits goes out anyway', async () => {
    const { conn, sent } = setup();
    conn.watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    conn.receive(view(1));
    await vi.advanceTimersByTimeAsync(0);
    // The commits that takes the pending seen with it.
    conn.flushSeen();
    expect(commits(sent)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(commits(sent)).toHaveLength(1);
  });
});
