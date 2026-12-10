// The commit point of a `kernel.respond` connection: every request before
// the oldest one still running, never that one.
import { describe, expect, it } from 'vitest';
import { createRunning } from './respond';

describe('createRunning', () => {
  it('commits nothing while the oldest request runs, then everything settled behind it', () => {
    const running = createRunning();
    const a = running.add({ offset: 0, seq: 0, partial: 1 });
    const b = running.add({ offset: 1, seq: 0, partial: 2 });
    const c = running.add({ offset: 2, seq: 1 });
    expect(running.settle(b)).toBeUndefined();
    expect(running.settle(c)).toBeUndefined();
    expect(running.settle(a)).toEqual({ point: { offset: 2, seq: 1 }, records: 3 });
    expect(running.size).toBe(0);
  });

  it('moves the commit one settled request at a time when they settle in order', () => {
    const running = createRunning();
    const a = running.add({ offset: 4, seq: 1 });
    const b = running.add({ offset: 5, seq: 2 });
    expect(running.settle(a)).toEqual({ point: { offset: 4, seq: 1 }, records: 1 });
    expect(running.settle(b)).toEqual({ point: { offset: 5, seq: 2 }, records: 1 });
  });

  it('stops at the first request still running, past ones settled after it', () => {
    const running = createRunning();
    const a = running.add({ offset: 0, seq: 1 });
    const b = running.add({ offset: 1, seq: 2 });
    const c = running.add({ offset: 2, seq: 3 });
    const d = running.add({ offset: 3, seq: 4 });
    expect(running.settle(a)).toEqual({ point: { offset: 0, seq: 1 }, records: 1 });
    expect(running.settle(c)).toBeUndefined();
    expect(running.settle(d)).toBeUndefined();
    expect(running.size).toBe(3);
    expect(running.settle(b)).toEqual({ point: { offset: 3, seq: 4 }, records: 3 });
  });

  it('ignores a second settle of the same request', () => {
    const running = createRunning();
    const a = running.add({ offset: 0, seq: 1 });
    const b = running.add({ offset: 1, seq: 2 });
    expect(running.settle(a)).toEqual({ point: { offset: 0, seq: 1 }, records: 1 });
    expect(running.settle(a)).toBeUndefined();
    expect(running.settle(b)).toEqual({ point: { offset: 1, seq: 2 }, records: 1 });
  });
});
