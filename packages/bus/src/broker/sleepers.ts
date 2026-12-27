import type { WatchKey } from '@isoloop/protocol';

/** One topic's sleepers. */
type TopicSleepers = {
  /** Woken by any record: subscribers and unfiltered watchers. */
  any: Set<string>;
  /** Keyed watchers by key: woken only by a record with one of their keys. */
  byKey: Map<WatchKey, Set<string>>;
  /** Each keyed sleeper's keys, to remove it from `byKey`. */
  keyed: Map<string, ReadonlySet<WatchKey>>;
};

/**
 * Suspended isolates by topic: who a record wakes (ADR 0001; ADR 0023,
 * points 24 and 46).
 *
 * A sleeper is an isolate id. One that slept with `keys` (a keyed watch) is
 * woken only by a record whose key is among them; a record with no key has
 * the key `null` (point 3). One that slept without `keys` (a subscription
 * or an unfiltered watch) is woken by any record, and on a topic it sleeps
 * on both ways, that wins.
 *
 * The key index exists only on topics with keyed sleepers, so an append on
 * any other topic does no key lookup, and on such a topic it does one,
 * however many isolates sleep there (point 46). Records that retention
 * removes wake nobody. A record that came before the isolate slept, and that
 * it didn't finish, is not looked up here: `Broker.detach` wakes for it.
 *
 * @internal
 */
export class Sleepers {
  readonly #topics = new Map<string, TopicSleepers>();
  #lookups = 0;

  /**
   * `isolateId` sleeps on `topic`: woken by any record, or with `keys` only
   * by a record with one of those keys.
   */
  sleep(topic: string, isolateId: string, keys?: ReadonlySet<WatchKey>): void {
    let t = this.#topics.get(topic);
    if (!t) this.#topics.set(topic, (t = { any: new Set(), byKey: new Map(), keyed: new Map() }));
    if (t.any.has(isolateId)) return;
    if (keys === undefined) {
      this.#dropKeyed(t, isolateId);
      t.any.add(isolateId);
      return;
    }
    const had = t.keyed.get(isolateId);
    const all = had ? new Set([...had, ...keys]) : new Set(keys);
    t.keyed.set(isolateId, all);
    for (const k of all) {
      let ids = t.byKey.get(k);
      if (!ids) t.byKey.set(k, (ids = new Set()));
      ids.add(isolateId);
    }
  }

  /** `isolateId` sleeps nowhere any more: it woke, attached again or stopped. */
  unsleep(isolateId: string): void {
    for (const [topic, t] of this.#topics) {
      t.any.delete(isolateId);
      this.#dropKeyed(t, isolateId);
      if (t.any.size === 0 && t.keyed.size === 0) this.#topics.delete(topic);
    }
  }

  /**
   * A record with `key` landed on `topic`: returns the isolates it wakes,
   * each once, and takes them out of every topic they slept on.
   */
  woken(topic: string, key: WatchKey): string[] {
    const t = this.#topics.get(topic);
    if (!t) return [];
    const ids = [...t.any];
    if (t.keyed.size > 0) {
      this.#lookups++;
      const byKey = t.byKey.get(key);
      if (byKey) ids.push(...byKey);
    }
    for (const id of ids) this.unsleep(id);
    return ids;
  }

  /** Key lookups made by `woken` since the bus worker started. For tests. */
  lookups(): number {
    return this.#lookups;
  }

  #dropKeyed(t: TopicSleepers, isolateId: string): void {
    const keys = t.keyed.get(isolateId);
    if (!keys) return;
    for (const k of keys) {
      const ids = t.byKey.get(k);
      ids?.delete(isolateId);
      if (ids?.size === 0) t.byKey.delete(k);
    }
    t.keyed.delete(isolateId);
  }
}
