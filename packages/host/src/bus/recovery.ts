/* Pure: listed in packages/host/tsconfig.pure.json.
 * Bus recovery as a pure state machine (ADR 0007): which bus worker is live,
 * what waits for the next one, what is sent again, when a bus starts in safe
 * mode, and what follows a start, a crash and a final failure, in order. It
 * runs the supervisor's `step` for the bus and turns its effects into the
 * bus's own. Workers, ports, timers and the connections live in
 * `controller.ts`, which feeds inputs in and carries each effect out at once.
 *
 * The page's code runs during some effects and may call the controller back:
 * `terminate` aborts respond handlers, `boot` and `send` read getters, and
 * `crash`, `failed`, `deadEnds`, `restart` and `reconnect` call the kernel's
 * listeners. So a step never plans past such a point from what it saw before
 * it: `lost`, `booted` and `spawned` are inputs of their own, which the
 * controller feeds from inside `terminate`, `boot` and `send`, and it reads
 * the connections as it goes through them.
 */
import {
  initialSupervision,
  step,
  type CrashReason,
  type IsolateSupervision,
  type Step,
  type SupervisorConfig,
  type SupervisorInput,
} from '../supervisor/machine';
import type { BusFailure } from './controller-types';

/** A crash this soon after `ready` still counts as one while loading (ADR 0007, decision 5). */
const SAFE_MODE_WINDOW_MS = 2000;
/** Crashes while loading, in a row, before the next bus boots in safe mode. */
const SAFE_MODE_AFTER = 2;

/**
 * A call the bus hasn't answered. `Q` is a message for the bus worker, which
 * the step only passes on.
 */
export type OpenCall<Q> = {
  id: string;
  q: Q;
  /** It goes to the next bus if this one dies before answering; without, it rejects. */
  resend: boolean;
  /** The generation it was made in: of the bus that ran, or of the next one while none did. */
  gen: number;
};

export type BusRecovery<Q> = {
  sup: IsolateSupervision;
  /** A bus worker runs. */
  live: boolean;
  /** Generation of the live bus worker, or of the next one while none runs. */
  gen: number;
  /** Some bus worker has sent `ready`. */
  everReady: boolean;
  /** When the live bus worker sent `ready`; unset while it loads. */
  readyAt: number | undefined;
  /** Crashes during or right after loading, in a row. */
  loadCrashes: number;
  /** A contracts error: down, and never started again (ADR 0003, decision 7). */
  fatal: boolean;
  /** Bus workers started after a crash, for the inspection feed. */
  restarts: number;
  /** Control messages waiting for a worker. */
  queue: readonly Q[];
};

export type RecoveryInput<Q> =
  | SupervisorInput
  /** A bus worker was created. `spawned` follows from inside `send`, once the queue is out. */
  | { k: 'started' }
  /** It was sent `boot`, which can read getters: what waits is taken only now. */
  | { k: 'booted' }
  | { k: 'fatal'; failure: BusFailure }
  /** The dead bus's respond handlers are aborted; `calls` have no answer, oldest first. */
  | { k: 'lost'; calls: readonly OpenCall<Q>[] }
  /** A message to send while no bus worker runs. */
  | { k: 'queue'; q: Q }
  /** Takes a message out of the queue. */
  | { k: 'unqueue'; q: Q }
  | { k: 'destroyed' };

export type RecoveryEffect<Q> =
  /** End the worker, abort the respond handlers, then feed `lost`. */
  | { k: 'terminate' }
  /** Start a new worker after `afterMs`, then feed `started`. Replaces a pending spawn. */
  | { k: 'spawn'; afterMs: number }
  /** These calls reject: the bus restarted before answering. */
  | { k: 'reject'; ids: readonly string[] }
  | { k: 'crash'; reason: CrashReason; message: string }
  /** Drop a pending spawn and fail every call, then report it. */
  | { k: 'failed'; failure: BusFailure }
  /** Isolates, hubs and the watch connection each get a port that rejects everything. */
  | { k: 'deadEnds'; message: string }
  /** Watches waiting for an answer fail, each with an error in the console. */
  | { k: 'watchFailed'; message: string }
  /** Send the new worker its first message, then feed `booted`. */
  | { k: 'boot'; safeMode: boolean; restart: boolean }
  /** Bind the respond connections to bus `gen`. */
  | { k: 'responders'; gen: number }
  /** Send what waited, then feed `spawned`. */
  | { k: 'send'; items: readonly Q[] }
  | { k: 'restart'; restarts: number }
  /** Open the inspection taps on bus `gen`. */
  | { k: 'taps'; gen: number }
  /** Move every other connection made to a bus older than `gen`. */
  | { k: 'reconnect'; gen: number };

export type RecoveryStep<Q> = { s: BusRecovery<Q>; effects: RecoveryEffect<Q>[] };

export const initialRecovery = <Q>(at: number): BusRecovery<Q> => ({
  sup: initialSupervision(at),
  live: false,
  gen: 0,
  everReady: false,
  readyAt: undefined,
  loadCrashes: 0,
  fatal: false,
  restarts: 0,
  queue: [],
});

/** The bus is down for good. */
export const isDown = (s: BusRecovery<unknown>): boolean => s.fatal || s.sup.state === 'failed';

/** One input. `hostLagMs` is the host's lateness so far, as for the supervisor's `step`. */
export function recoveryStep<Q>(
  s: BusRecovery<Q>,
  input: RecoveryInput<Q>,
  cfg: SupervisorConfig,
  hostLagMs: number,
): RecoveryStep<Q> {
  const { gen, queue } = s;
  if (input.k === 'queue') return { s: { ...s, queue: [...queue, input.q] }, effects: [] };
  if (input.k === 'unqueue')
    return { s: { ...s, queue: queue.filter((q) => q !== input.q) }, effects: [] };
  if (input.k === 'destroyed') return { s: { ...s, live: false }, effects: [] };
  if (input.k === 'fatal') return failed({ ...s, fatal: true }, input.failure);
  if (input.k === 'lost') return lost(s, input.calls);
  if (input.k === 'started') {
    // A persisted record is the likely cause of crashing while loading, again.
    const safeMode = s.loadCrashes >= SAFE_MODE_AFTER;
    return {
      s: {
        ...s,
        live: true,
        readyAt: undefined,
        loadCrashes: safeMode ? 0 : s.loadCrashes,
      },
      effects: [{ k: 'boot', safeMode, restart: gen > 0 }],
    };
  }
  if (input.k === 'booted')
    return {
      s: { ...s, queue: [] },
      effects: [
        // Respond connections first, so their subscribes are on the way before the
        // queue goes out and isolates reconnect (ADR 0030, decision 8).
        { k: 'responders', gen },
        { k: 'send', items: queue },
      ],
    };
  return supervised(s, input, step(s.sup, input, cfg, hostLagMs));
}

/** What the supervisor's step means for the bus, in the supervisor's order. */
function supervised<Q>(
  s: BusRecovery<Q>,
  input: SupervisorInput,
  { s: sup, effects }: Step,
): RecoveryStep<Q> {
  const { gen } = s;
  let next: BusRecovery<Q> = { ...s, sup };
  const out: RecoveryEffect<Q>[] = [];
  const then = (part: RecoveryStep<Q>): void => {
    next = part.s;
    out.push(...part.effects);
  };
  if (input.k === 'ready') next = { ...next, everReady: true, readyAt: input.at };
  if (input.k === 'spawned') {
    if (gen > 0) {
      next = { ...next, restarts: s.restarts + 1 };
      out.push({ k: 'restart', restarts: sup.restarts });
    }
    // Connections made to an older bus move to this one. The bus buffers
    // their publishes while it loads its contracts (ADR 0003, decision 8).
    out.push({ k: 'taps', gen }, { k: 'reconnect', gen });
  }
  for (const fx of effects) {
    if (fx.k === 'terminate') then(ended(next));
    else if (fx.k === 'spawn') out.push(fx);
    else if (fx.k === 'emit' && fx.event === 'isolate:crash') {
      const at = 'at' in input ? input.at : 0;
      const loading = s.readyAt === undefined || at - s.readyAt < SAFE_MODE_WINDOW_MS;
      next = { ...next, loadCrashes: loading ? s.loadCrashes + 1 : 0 };
      out.push({ k: 'crash', ...fx.data });
    } else if (fx.k === 'emit' && fx.event === 'isolate:failed') then(failed(next, fx.data));
  }
  return { s: next, effects: out };
}

/** The bus died, and none runs: which open calls wait for the next one, and which reject. */
function lost<Q>(s: BusRecovery<Q>, calls: readonly OpenCall<Q>[]): RecoveryStep<Q> {
  // One made since the bus died (in an `abort` listener) is the next bus's already.
  const sent = calls.filter((c) => c.gen < s.gen);
  // Calls the dead worker never answered. Publishes go to the next bus, in
  // order: a persistent topic answers one it already wrote by its id, and a
  // memory topic's log is gone, so nothing duplicates (ADR 0007, step 6).
  // Anything else (a drop) may or may not have happened, so it rejects.
  const again = sent.filter((c) => c.resend).map((c) => c.q);
  return {
    // With no next bus, `failed` comes next and fails them all.
    s: isDown(s) ? s : { ...s, queue: [...s.queue, ...again] },
    effects: [{ k: 'reject', ids: sent.filter((c) => !c.resend).map((c) => c.id) }],
  };
}

/** The live bus worker ends, if one runs. The next one is a new generation. */
const ended = <Q>(s: BusRecovery<Q>): RecoveryStep<Q> =>
  s.live
    ? { s: { ...s, live: false, gen: s.gen + 1 }, effects: [{ k: 'terminate' }] }
    : { s, effects: [] };

/** No bus starts any more. */
function failed<Q>(s: BusRecovery<Q>, failure: BusFailure): RecoveryStep<Q> {
  const end = ended(s);
  return {
    s: { ...end.s, queue: [] },
    effects: [
      ...end.effects,
      { k: 'failed', failure },
      // Crash loop: isolates keep running, each on a port that rejects everything.
      // After a contracts error none run, and only the host's watches are left.
      { k: 'code' in failure ? 'watchFailed' : 'deadEnds', message: failure.message },
    ],
  };
}
