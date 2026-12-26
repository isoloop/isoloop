import { matchAny, type BusRecord, type CallError } from '@isoloop/protocol';
import type { LogEngine } from '../engine/types';
import type { Topic } from './connection';

/**
 * Gets each record appended to a tapped topic (ADR 0020, decision 3), with
 * its estimated size. A tap is not a consumer: it has no cursor or credit.
 *
 * @internal
 */
export type TapSink = (topic: string, rec: BusRecord, bytes: number) => void;

/** What the taps and the reads need from the broker. */
export type TapsOptions = { engine: LogEngine; topics: ReadonlyMap<string, Topic> };

/** Inspection: records as they are appended, and the last ones of a topic (ADR 0020, decision 3). */
export class Taps {
  readonly #engine: LogEngine;
  readonly #topics: ReadonlyMap<string, Topic>;
  /**
   * The taps, with the topic patterns each one matches. The broker reads the
   * size, so an append on a bus without taps makes no call here.
   */
  readonly sinks: Map<TapSink, readonly string[]> = new Map();

  constructor(opts: TapsOptions) {
    this.#engine = opts.engine;
    this.#topics = opts.topics;
  }

  /** Hands an appended record to the taps on its topic. */
  send(name: string, rec: BusRecord, bytes: number): void {
    for (const [sink, patterns] of this.sinks) {
      if (!matchAny(patterns, name)) continue;
      try {
        sink(name, rec, bytes);
      } catch (e) {
        console.error('[isoloop] bus: a tap threw', e);
      }
    }
  }

  /**
   * The inspection feed's tap (ADR 0020, decision 3): `sink` gets every
   * record appended to a topic matching one of `patterns` from now on,
   * through the publish pipeline. Seeds copying into a topic before it opens
   * aren't tapped. Returns the function that ends it.
   */
  tap(patterns: readonly string[], sink: TapSink): () => void {
    this.sinks.set(sink, [...patterns]);
    return () => {
      this.sinks.delete(sink);
    };
  }

  /**
   * The last `last` retained records of `topic`, oldest first (ADR 0020,
   * decision 3), paging evicted records in from disk when needed. Seed
   * sources the contracts don't list are unknown here, as to isolates.
   */
  async read(
    name: string,
    last: number,
  ): Promise<{ ok: true; records: BusRecord[] } | { ok: false; error: CallError }> {
    if (!this.#topics.has(name))
      return { ok: false, error: { code: 'unknown_topic', message: `unknown topic ${name}` } };
    if (!Number.isInteger(last) || last < 1)
      return {
        ok: false,
        error: { code: 'invalid', message: 'last must be a positive whole number' },
      };
    const tail = this.#engine.tail(name);
    const head = this.#engine.head(name);
    // Compaction and expiry leave gaps, so widen the window until it holds
    // `last` records or reaches the tail.
    let span = last;
    for (;;) {
      const from = Math.max(tail, head - span);
      // Each wider window depends on what the last one held, so the pages load in turn.
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      if (!this.#engine.readable(name, from)) await this.#engine.page(name, from);
      const got = this.#engine.read(name, from, Number.MAX_SAFE_INTEGER);
      if (got.length >= last || from <= this.#engine.tail(name))
        return { ok: true, records: got.slice(-last) };
      span *= 2;
    }
  }
}
