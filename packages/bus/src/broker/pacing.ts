/*
 * Adaptive delivery (ADR 0028, decision 2, amended by decision 5). Each
 * subscription, and each consumer group, has a window. One that sent no
 * `deliver` in its current window is idle: its next record goes out at once.
 * Sending makes it busy until the window ends; records that arrive meanwhile
 * wait for the end, or go out at once when `max` are ready. At the end the
 * broker pumps again: if that sends, a new window starts; if not, the
 * subscription is idle again.
 *
 * Idle is judged from deliveries, not from commits or credit: clients commit
 * once per commit interval (100 ms by default), so uncommitted records would
 * make almost every stream look busy and hold lone records for nothing.
 *
 * The window's timer is set from inside the previous one while a stream stays
 * busy, so browsers raise it to about 4 ms after a few rounds (the HTML
 * timer nesting rule). The bench figures behind ADR 0028 were measured that way.
 */
import type { Timers } from './connection';

/** One subscription's or group's window. */
export type Window = {
  /** A timer is running; its end pumps. */
  armed: boolean;
  /** A `deliver` went out in the current window: later records wait for its end. */
  busy: boolean;
};

export const newWindow = (): Window => ({ armed: false, busy: false });

export type Pacer = {
  /**
   * True when a pump should wait for the window's end, which then calls
   * `pump`; false to pump now. `ready` is how many records could go out.
   */
  hold(w: Window, ready: number, pump: () => void): boolean;
  /** A `deliver` went out: the window is busy until it ends. */
  sent(w: Window, pump: () => void): void;
};

/** The pacer for a window and cap, or `undefined` for a 0 ms window: every record at once. */
export function createPacer(o: {
  windowMs: number;
  max: number;
  timers: Timers;
}): Pacer | undefined {
  if (o.windowMs <= 0) return undefined;
  const arm = (w: Window, pump: () => void): void => {
    if (w.armed) return;
    w.armed = true;
    o.timers.set(() => {
      w.armed = false;
      // Idle again, unless the pump at the window's end sends.
      w.busy = false;
      pump();
    }, o.windowMs);
  };
  return {
    hold(w, ready, pump) {
      if (!w.busy || ready >= o.max) return false;
      arm(w, pump);
      return true;
    },
    sent(w, pump) {
      w.busy = true;
      arm(w, pump);
    },
  };
}
