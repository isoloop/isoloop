import { describe, expect, it } from 'vitest';
import { Sleepers } from './sleepers';

describe('Sleepers (ADR 0023, point 46)', () => {
  it('wakes an unfiltered sleeper on any key, once', () => {
    const s = new Sleepers();
    s.sleep('t', 'A');
    expect(s.woken('t', 'x')).toEqual(['A']);
    expect(s.woken('t', 'x')).toEqual([]);
  });

  it('wakes a keyed sleeper only on its keys', () => {
    const s = new Sleepers();
    s.sleep('t', 'A', new Set(['a', 'b']));
    expect(s.woken('t', 'c')).toEqual([]);
    expect(s.woken('t', 'b')).toEqual(['A']);
    expect(s.woken('t', 'a')).toEqual([]);
  });

  it('treats a record without a key as the null key', () => {
    const s = new Sleepers();
    s.sleep('t', 'A', new Set([null]));
    s.sleep('t', 'B', new Set(['a']));
    expect(s.woken('t', null)).toEqual(['A']);
  });

  it('wakes unfiltered and matching keyed sleepers together, leaving the rest asleep', () => {
    const s = new Sleepers();
    s.sleep('t', 'any');
    s.sleep('t', 'ka', new Set(['a']));
    s.sleep('t', 'kb', new Set(['b']));
    expect(new Set(s.woken('t', 'a'))).toEqual(new Set(['any', 'ka']));
    expect(s.woken('t', 'b')).toEqual(['kb']);
  });

  it('lets an unfiltered sleep win over a keyed one on the same topic, in either order', () => {
    const s = new Sleepers();
    s.sleep('t', 'A', new Set(['a']));
    s.sleep('t', 'A');
    s.sleep('t', 'B');
    s.sleep('t', 'B', new Set(['b']));
    expect(new Set(s.woken('t', 'z'))).toEqual(new Set(['A', 'B']));
  });

  it('takes a woken isolate off every topic it slept on', () => {
    const s = new Sleepers();
    s.sleep('t', 'A', new Set(['a']));
    s.sleep('u', 'A');
    expect(s.woken('t', 'a')).toEqual(['A']);
    expect(s.woken('u', 'x')).toEqual([]);
  });

  it('forgets a sleeper on unsleep', () => {
    const s = new Sleepers();
    s.sleep('t', 'A', new Set(['a']));
    s.unsleep('A');
    expect(s.woken('t', 'a')).toEqual([]);
  });

  it('looks up a key only on topics with keyed sleepers, once per record', () => {
    const s = new Sleepers();
    s.sleep('plain', 'A');
    s.woken('plain', 'x');
    s.woken('empty', 'x');
    expect(s.lookups()).toBe(0);
    for (let i = 0; i < 50; i++) s.sleep('keyed', `K${i}`, new Set([`k${i}`]));
    s.woken('keyed', 'nobody');
    expect(s.lookups()).toBe(1);
  });
});
