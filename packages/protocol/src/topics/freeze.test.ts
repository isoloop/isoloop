import { describe, expect, it } from 'vitest';
import { deepFreeze } from './freeze';

describe('deepFreeze (ADR 0023, point 40)', () => {
  it('freezes nested objects and arrays', () => {
    const v = deepFreeze({ a: { b: [{ c: 1 }, [2]] } });
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(v.a)).toBe(true);
    expect(Object.isFrozen(v.a.b)).toBe(true);
    expect(Object.isFrozen(v.a.b[0])).toBe(true);
    expect(Object.isFrozen(v.a.b[1])).toBe(true);
    expect(() => {
      (v.a as { b: unknown }).b = 1;
    }).toThrow(TypeError);
  });

  it('returns the same value and accepts primitives', () => {
    const o = { x: 1 };
    expect(deepFreeze(o)).toBe(o);
    expect(deepFreeze(5)).toBe(5);
    expect(deepFreeze(null)).toBe(null);
    expect(deepFreeze(undefined)).toBe(undefined);
  });

  it('stops at a value that is already frozen', () => {
    const inner = { n: 1 };
    const frozen = Object.freeze({ inner });
    deepFreeze({ frozen });
    expect(Object.isFrozen(inner)).toBe(false);
  });

  it('survives cycles', () => {
    const a: { self?: unknown; list: unknown[] } = { list: [] };
    a.self = a;
    a.list.push(a);
    deepFreeze(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.list)).toBe(true);
  });

  it('skips typed arrays and DataView, and still freezes the parent', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const dv = new DataView(new ArrayBuffer(4));
    const v = deepFreeze({ bytes, dv, other: { k: 1 } });
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(v.other)).toBe(true);
    expect(Object.isFrozen(bytes)).toBe(false);
    expect(Object.isFrozen(dv)).toBe(false);
    bytes[0] = 9;
    expect(bytes[0]).toBe(9);
  });

  it('leaves ArrayBuffer, Map, Set, Date and Blob unfrozen', () => {
    const m = new Map([[1, { deep: 1 }]]);
    const s = new Set([1]);
    const d = new Date(0);
    const buf = new ArrayBuffer(2);
    const blob = new Blob(['x']);
    const v = deepFreeze({ m, s, d, buf, blob });
    expect(Object.isFrozen(v)).toBe(true);
    for (const x of [m, s, d, buf, blob]) expect(Object.isFrozen(x)).toBe(false);
    expect(Object.isFrozen(m.get(1))).toBe(false);
    m.set(2, { deep: 2 });
    expect(m.size).toBe(2);
  });
});
