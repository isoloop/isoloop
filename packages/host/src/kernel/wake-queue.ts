/* Pure: listed in packages/host/tsconfig.pure.json.
 * The wake queue as a pure state machine (ADR 0001): which suspended isolates
 * start next, a limited number at once, visible surfaces first in on-screen
 * order. `kernel/sleep.ts` feeds inputs in and carries each effect out at once.
 *
 * Starting an isolate runs the page's listeners, which may wake, stop or spawn
 * another before the round is over. So a step never plans past a start: after
 * each one, `next` says who has the remaining ids now.
 *
 * `K` is an isolate, not its id: one stopped and another spawned with its id
 * are two. The step only compares them.
 */
import { assertNever } from '@isoloop/protocol';
import type { IsolateState } from '../supervisor/machine';

export type Wakes<K> = {
  /** Waiting, oldest first. */
  queue: readonly K[];
  /** Asked to wake and not started since: another wake doesn't queue them again. */
  asked: readonly K[];
  /** Started from the queue and not yet seen out of `loading`. */
  waking: readonly K[];
};

export type WakeInput<K> =
  | { k: 'wake'; who: K }
  /** It starts, from the queue or not: it no longer waits. */
  | { k: 'started'; who: K }
  /** Begins a round, with every isolate there is and at most `max` starting at once. */
  | { k: 'pump'; members: ReadonlyMap<K, IsolateState>; max: number }
  /** The round's order. */
  | { k: 'ordered'; ids: readonly string[]; room: number }
  /** `here`: the isolate that has each of `ids` now, if any. */
  | { k: 'next'; ids: readonly string[]; here: readonly (K | undefined)[]; room: number };

export type WakeEffect<K> =
  /** Put these in `wakeOrder`, then feed `ordered`. */
  | { k: 'order'; who: readonly K[]; room: number }
  | { k: 'start'; who: K }
  /** Feed `next`. */
  | { k: 'next'; ids: readonly string[]; room: number };

export type WakeStep<K> = { s: Wakes<K>; effects: WakeEffect<K>[] };

/** On-screen order: top to bottom, then left to right; headless last. */
export function wakeOrder(
  items: readonly { id: string; rect: { top: number; left: number } | undefined }[],
): string[] {
  const ranked = items.map((x, i) => ({ ...x, i }));
  ranked.sort((a, b) => {
    if (!a.rect || !b.rect) return a.rect ? -1 : b.rect ? 1 : a.i - b.i;
    return a.rect.top - b.rect.top || a.rect.left - b.rect.left || a.i - b.i;
  });
  return ranked.map((x) => x.id);
}

/** `list` without the first `who`. */
const without = <K>(list: readonly K[], who: K): K[] => {
  const at = list.indexOf(who);
  return list.filter((_, i) => i !== at);
};

export function wakeStep<K>(s: Wakes<K>, input: WakeInput<K>): WakeStep<K> {
  switch (input.k) {
    case 'wake': {
      const { who } = input;
      return {
        s: s.asked.includes(who) ? s : { ...s, queue: [...s.queue, who], asked: [...s.asked, who] },
        effects: [],
      };
    }

    case 'started': {
      const { who } = input;
      return {
        s: { ...s, queue: without(s.queue, who), asked: without(s.asked, who) },
        effects: [],
      };
    }

    case 'pump': {
      const { members } = input;
      const asked = s.asked.filter((x) => members.has(x));
      const waking = s.waking.filter((x) => members.get(x) === 'loading');
      const room = input.max - waking.length;
      return {
        s: { ...s, asked, waking },
        effects:
          room <= 0 || s.queue.length === 0
            ? []
            : [
                // One that has stopped or failed leaves the queue here.
                { k: 'order', who: s.queue.filter((x) => members.get(x) === 'suspended'), room },
              ],
      };
    }

    case 'ordered':
      return { s: { ...s, queue: [] }, effects: [{ ...input, k: 'next' }] };

    case 'next': {
      const { ids, here, room } = input;
      const there = here.filter((x) => x !== undefined);
      const [who] = there;
      if (who === undefined) return { s, effects: [] };
      if (room <= 0) return { s: { ...s, queue: [...s.queue, ...there] }, effects: [] };
      return {
        s: { ...s, waking: [...without(s.waking, who), who] },
        effects: [
          { k: 'start', who },
          { k: 'next', ids: ids.slice(here.indexOf(who) + 1), room: room - 1 },
        ],
      };
    }

    default:
      return assertNever(input, 'Unknown wake input');
  }
}
