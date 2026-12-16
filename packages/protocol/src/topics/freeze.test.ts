import { describe, expect, it, vi } from 'vitest';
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

  it('stops at a plain object that is already frozen', () => {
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

  it('freezes what a Map and a Set hold, keys included, and leaves them open', () => {
    const key = { id: 1 };
    const entry = { deep: { n: 1 } };
    const member = { tag: ['a'] };
    const m = new Map<unknown, unknown>([[key, entry]]);
    const s = new Set<unknown>([member]);
    const v = deepFreeze({ m, s });
    expect(Object.isFrozen(v)).toBe(true);
    for (const x of [key, entry, entry.deep, member, member.tag]) {
      expect(Object.isFrozen(x)).toBe(true);
    }
    expect(Object.isFrozen(m)).toBe(false);
    expect(Object.isFrozen(s)).toBe(false);
    m.set(2, { deep: 2 });
    s.add(2);
    m.delete(key);
    expect(m.size).toBe(1);
    expect(s.size).toBe(2);
  });

  it('freezes a Map in a Set in an array, and a Map in a Map, all the way down', () => {
    const leaf = { x: 1 };
    const inner = new Map([['k', leaf]]);
    const outer = new Map([['inner', inner]]);
    const list = [new Set([outer])];
    deepFreeze(list);
    expect(Object.isFrozen(list)).toBe(true);
    expect(Object.isFrozen(leaf)).toBe(true);
    expect(Object.isFrozen(inner)).toBe(false);
  });

  it('walks a Map or a Set that is already frozen', () => {
    const entry = { n: 1 };
    const member = { n: 2 };
    const m = Object.freeze(new Map([['a', entry]]));
    const s = Object.freeze(new Set([member]));
    deepFreeze({ m, s });
    expect(Object.isFrozen(entry)).toBe(true);
    expect(Object.isFrozen(member)).toBe(true);
  });

  it('walks a Map made not extensible while empty, which counts as frozen', () => {
    // With no own properties, it counts as frozen once it isn't extensible,
    // yet `set` still fills it.
    const late = Object.preventExtensions(new Map<string, { n: number }>());
    expect(Object.isFrozen(late)).toBe(true);
    late.set('b', { n: 3 });
    deepFreeze([late]);
    expect(Object.isFrozen(late.get('b'))).toBe(true);
  });

  it("walks a Map's and a Set's own entries, whatever a subclass's iterators return", () => {
    const decoy = { decoy: true };
    class OddMap extends Map<unknown, unknown> {
      override [Symbol.iterator](): MapIterator<[unknown, unknown]> {
        return new Map<unknown, unknown>().entries();
      }
      override entries(): MapIterator<[unknown, unknown]> {
        return new Map<unknown, unknown>().entries();
      }
    }
    class OddSet extends Set<unknown> {
      override [Symbol.iterator](): SetIterator<unknown> {
        return new Set<unknown>([decoy]).values();
      }
      override values(): SetIterator<unknown> {
        return new Set<unknown>([decoy]).values();
      }
    }
    const key = { k: 1 };
    const value = { v: 1 };
    const member = { s: 1 };
    deepFreeze({ m: new OddMap([[key, value]]), s: new OddSet([member]) });
    for (const x of [key, value, member]) expect(Object.isFrozen(x)).toBe(true);
    expect(Object.isFrozen(decoy)).toBe(false);
  });

  it('ends on a cycle through a Map or a Set, and on one reached twice', () => {
    const m = new Map<unknown, unknown>();
    m.set(m, m);
    const s = new Set<unknown>();
    s.add(s);
    const obj: { m?: unknown } = {};
    const back = new Map<string, unknown>([['obj', obj]]);
    obj.m = back;
    const shared = new Map([['a', { n: 1 }]]);
    const v = deepFreeze({ m, s, obj, one: shared, two: shared, set: new Set([s, m]) });
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(obj)).toBe(true);
    expect(Object.isFrozen(shared.get('a'))).toBe(true);
  });

  it('makes no WeakSet for a value with no Map or Set, and one per walk otherwise', () => {
    let made = 0;
    const Real = WeakSet;
    class Counting<T extends WeakKey> extends Real<T> {
      constructor() {
        super();
        made += 1;
      }
    }
    vi.stubGlobal('WeakSet', Counting);
    try {
      const plain = deepFreeze({ a: [{ b: 1 }, [2, { c: 'x' }]], d: { e: null } });
      expect(made).toBe(0);
      expect(Object.isFrozen(plain.a[1])).toBe(true);
      deepFreeze({ one: new Map([[1, {}]]), two: [new Set([{}]), new Map()] });
      expect(made).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves ArrayBuffer, Date, RegExp and Blob unfrozen', () => {
    const d = new Date(0);
    const buf = new ArrayBuffer(2);
    const blob = new Blob(['x']);
    const re = /a/g;
    const v = deepFreeze({ d, buf, blob, re });
    expect(Object.isFrozen(v)).toBe(true);
    for (const x of [d, buf, blob, re]) expect(Object.isFrozen(x)).toBe(false);
    expect(re.exec('aa')?.index).toBe(0);
    expect(re.exec('aa')?.index).toBe(1);
  });

  it('leaves an Error and what its cause holds unfrozen', () => {
    const cause = { reason: { code: 1 } };
    const e = new Error('x', { cause });
    const v = deepFreeze({ e });
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(e)).toBe(false);
    expect(Object.isFrozen(cause)).toBe(false);
    expect(Object.isFrozen(cause.reason)).toBe(false);
  });

  it("freezes what an Error's cause holds when the value also reaches it through a plain part", () => {
    const cause = { reason: { code: 1 } };
    const e = new Error('x', { cause });
    deepFreeze({ e, also: cause });
    expect(Object.isFrozen(e)).toBe(false);
    expect(Object.isFrozen(cause)).toBe(true);
    expect(Object.isFrozen(cause.reason)).toBe(true);
  });
});
