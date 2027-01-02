/* Pure: listed in packages/host/tsconfig.pure.json.
 * The wake queue as a pure state machine (ADR 0001): which suspended isolates
 * start next, a limited number at once, visible surfaces first in on-screen
 * order. `kernel/sleep.ts` feeds inputs in and carries each effect out at once.
 *
 * Starting an isolate runs the page's listeners, which may wake, stop or spawn
 * another before the round is over. So a step never plans past a start: after
 * each one, `next` asks what state the remaining ones are in now.
 *
 * `K` is an isolate, not its id: one stopped and another spawned with its id
 * are two. The step only compares them.
 *
 * Many can wake at once, each with a round of its own that mostly finds no
 * room. So a round reads states one by one, and looks through all that wait
 * only when it can start some. One that starts without having waited copies nothing.
 */
import { assertNever } from '@isoloop/protocol';
import type { IsolateState } from '../supervisor/machine';

export type Wakes<K> = {
  /** Waiting, oldest first. */
  queue: readonly K[];
  /** Asked to wake and not started since: another wake doesn't queue them again. */
  asked: ReadonlySet<K>;
  /** Started from the queue and not yet seen out of `loading`. */
  waking: readonly K[];
};

export type WakeInput<K> =
  /** These wake together: one isolate, or the sleeping members of its pool. */
  | { k: 'wake'; who: readonly K[] }
  /** It starts, from the queue or not: it no longer waits. */
  | { k: 'started'; who: K }
  /** Begins a round, with at most `max` starting at once. `state`: `undefined` for one that's gone. */
  | { k: 'pump'; state: (who: K) => IsolateState | undefined; max: number }
  /** The round's order. */
  | { k: 'ordered'; who: readonly K[]; room: number }
  /** `state`: as for `pump`. With room, not asked past the one that starts. */
  | { k: 'next'; who: readonly K[]; state: (who: K) => IsolateState | undefined; room: number };

export type WakeEffect<K> =
  /** Put these in `wakeOrder`, then feed `ordered`. */
  | { k: 'order'; who: readonly K[]; room: number }
  | { k: 'start'; who: K }
  /** Feed `next`. */
  | { k: 'next'; who: readonly K[]; room: number };

export type WakeStep<K> = { s: Wakes<K>; effects: WakeEffect<K>[] };

/** On-screen order: top to bottom, then left to right; headless last. */
export function wakeOrder<K>(
  items: readonly { who: K; rect: { top: number; left: number } | undefined }[],
): K[] {
  const ranked = items.map((x, i) => ({ ...x, i }));
  ranked.sort((a, b) => {
    if (!a.rect || !b.rect) return a.rect ? -1 : b.rect ? 1 : a.i - b.i;
    return a.rect.top - b.rect.top || a.rect.left - b.rect.left || a.i - b.i;
  });
  return ranked.map((x) => x.who);
}

/** `list` without the first `who`, or `list` itself when `who` isn't in it. */
const without = <K>(list: readonly K[], who: K): readonly K[] => {
  const at = list.indexOf(who);
  return at < 0 ? list : list.filter((_, i) => i !== at);
};

export function wakeStep<K>(s: Wakes<K>, input: WakeInput<K>): WakeStep<K> {
  switch (input.k) {
    case 'wake': {
      const who = input.who.filter((x) => !s.asked.has(x));
      if (who.length === 0) return { s, effects: [] };
      const asked = new Set(s.asked);
      for (const x of who) asked.add(x);
      return { s: { ...s, queue: [...s.queue, ...who], asked }, effects: [] };
    }

    case 'started': {
      const { who } = input;
      const queue = without(s.queue, who);
      if (queue === s.queue && !s.asked.has(who)) return { s, effects: [] };
      const asked = new Set(s.asked);
      asked.delete(who);
      return { s: { ...s, queue, asked }, effects: [] };
    }

    case 'pump': {
      const { state } = input;
      const waking = s.waking.filter((x) => state(x) === 'loading');
      const room = input.max - waking.length;
      if (room <= 0 || s.queue.length === 0) return { s: { ...s, waking }, effects: [] };
      const asked = new Set(s.asked);
      for (const x of s.asked) if (state(x) === undefined) asked.delete(x);
      return {
        s: { ...s, asked, waking },
        // One that has stopped or failed leaves the queue here.
        effects: [{ k: 'order', who: s.queue.filter((x) => state(x) === 'suspended'), room }],
      };
    }

    case 'ordered':
      return { s: { ...s, queue: [] }, effects: [{ ...input, k: 'next' }] };

    case 'next': {
      // One that a listener stopped, restarted or woke meanwhile no longer waits.
      const { state, room } = input;
      if (room <= 0) {
        const rest = input.who.filter((x) => state(x) === 'suspended');
        return { s: { ...s, queue: [...s.queue, ...rest] }, effects: [] };
      }
      for (const [i, who] of input.who.entries()) {
        if (state(who) !== 'suspended') continue;
        return {
          s: { ...s, waking: [...without(s.waking, who), who] },
          effects: [
            { k: 'start', who },
            { k: 'next', who: input.who.slice(i + 1), room: room - 1 },
          ],
        };
      }
      return { s, effects: [] };
    }

    default:
      return assertNever(input, 'Unknown wake input');
  }
}
