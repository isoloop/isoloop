import { describe, expect, it } from 'vitest';
import { blobBytes, estimateSize } from './size';

describe('estimateSize', () => {
  it('grows with content', () => {
    expect(estimateSize('x'.repeat(1000))).toBeGreaterThan(2000);
    expect(estimateSize({ a: 'x'.repeat(1000) })).toBeGreaterThan(estimateSize('x'.repeat(1000)));
    expect(estimateSize(new Uint8Array(4096))).toBeGreaterThan(4096);
    expect(estimateSize([1, 2, 3])).toBeLessThan(64);
    expect(estimateSize(new Map([['k', 'x'.repeat(500)]]))).toBeGreaterThan(1000);
  });

  it('counts a cycle once and stops early past the limit', () => {
    const a: Record<string, unknown> = { s: 'x'.repeat(100) };
    a['self'] = a;
    expect(estimateSize(a)).toBeLessThan(400);
    const big = { a: 'x'.repeat(10_000), b: 'x'.repeat(10_000), c: 'x'.repeat(10_000) };
    const early = estimateSize(big, 1000);
    expect(early).toBeGreaterThan(1000);
    expect(early).toBeLessThan(estimateSize(big));
  });
});

describe('a Blob or File', () => {
  const blob = new Blob(['x'.repeat(1_000_000)]);
  const file = new File(['y'.repeat(500_000)], 'app.log');

  it('counts as a handle in the estimate, whatever its size', () => {
    expect(estimateSize(blob)).toBe(8);
    expect(estimateSize(file)).toBe(8);
    expect(estimateSize({ file })).toBe(estimateSize({ file: new File([], 'empty') }));
  });

  it('has its content counted by blobBytes, wherever the value holds it', () => {
    expect(blobBytes(blob)).toBe(1_000_000);
    expect(blobBytes(file)).toBe(500_000);
    expect(blobBytes({ id: 1, a: { b: [file, 'z'] } })).toBe(500_000);
    expect(blobBytes(new Map<unknown, unknown>([[blob, new Set([file])]]))).toBe(1_500_000);
  });

  it('is counted once by blobBytes when the value holds it twice, cycles included', () => {
    const v: Record<string, unknown> = { a: file, b: file, c: [blob] };
    v['self'] = v;
    expect(blobBytes(v)).toBe(1_500_000);
  });

  it('is all blobBytes counts', () => {
    for (const v of [null, undefined, 'text', 1, { a: [1, 'x'] }, new Uint8Array(64), new Date(0)])
      expect(blobBytes(v)).toBe(0);
  });
});
