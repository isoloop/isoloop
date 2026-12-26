export type ListenerFn = (event: Event) => void;
type Listener = { fn: ListenerFn | { handleEvent: ListenerFn }; capture: boolean; once: boolean };

/** Strings as the DOM coerces them: numbers and booleans become text, null and undefined empty. */
export const str = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint'
      ? String(v)
      : '';

export const domError = (name: string, message: string): Error => {
  const e = new Error(message);
  e.name = name;
  return e;
};

/** Listener storage and capture/bubble dispatch through `isoParentTarget()`. */
export class WEventTarget {
  /** @internal */ isoListeners: Map<string, Listener[]> = new Map();

  /** @internal */ isoParentTarget(): WEventTarget | null {
    return null;
  }

  /** @internal Called when the first listener of `type` is added, or the last removed. */
  isoListenChanged(_type: string, _on: boolean): void {}

  addEventListener(
    type: string,
    fn: ListenerFn | { handleEvent: ListenerFn } | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (!fn) return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const once = typeof options === 'object' && Boolean(options.once);
    const list = this.isoListeners.get(type) ?? [];
    if (list.some((l) => l.fn === fn && l.capture === capture)) return;
    list.push({ fn, capture, once });
    this.isoListeners.set(type, list);
    if (list.length === 1) this.isoListenChanged(type, true);
  }

  removeEventListener(
    type: string,
    fn: ListenerFn | { handleEvent: ListenerFn } | null,
    options?: boolean | EventListenerOptions,
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.isoListeners.get(type);
    if (!list) return;
    const i = list.findIndex((l) => l.fn === fn && l.capture === capture);
    if (i < 0) return;
    list.splice(i, 1);
    if (list.length === 0) {
      this.isoListeners.delete(type);
      this.isoListenChanged(type, false);
    }
  }

  /** Capture from the top, then the target, then bubble (if `bubbles`). */
  dispatchEvent(event: Event): boolean {
    const path: WEventTarget[] = [this];
    for (let t = this.isoParentTarget(); t; t = t.isoParentTarget()) path.push(t);
    let stopped = false;
    let stoppedNow = false;
    const stop = event.stopPropagation.bind(event);
    const stopNow = event.stopImmediatePropagation.bind(event);
    Object.defineProperties(event, {
      target: { value: this, configurable: true },
      srcElement: { value: this, configurable: true },
      stopPropagation: {
        value: () => {
          stopped = true;
          stop();
        },
        configurable: true,
      },
      stopImmediatePropagation: {
        value: () => {
          stopped = true;
          stoppedNow = true;
          stopNow();
        },
        configurable: true,
      },
      composedPath: { value: () => path.slice(), configurable: true },
    });
    const invoke = (t: WEventTarget, phase: number, capture: boolean | null) => {
      Object.defineProperties(event, {
        currentTarget: { value: t, configurable: true },
        eventPhase: { value: phase, configurable: true },
      });
      for (const l of (t.isoListeners.get(event.type) ?? []).slice()) {
        if (capture !== null && l.capture !== capture) continue;
        if (l.once) t.removeEventListener(event.type, l.fn, l.capture);
        if (typeof l.fn === 'function') l.fn.call(t, event);
        else l.fn.handleEvent(event);
        if (stoppedNow) return;
      }
    };
    // [target, eventPhase, capture listeners only?]: capture top-down, target, bubble bottom-up.
    const phases: [WEventTarget, number, boolean | null][] = [];
    for (let i = path.length - 1; i > 0; i--) {
      const t = path[i];
      if (t) phases.push([t, 1, true]);
    }
    phases.push([this, 2, null]);
    if (event.bubbles) for (const t of path.slice(1)) phases.push([t, 3, false]);
    for (const [t, phase, capture] of phases) {
      if (stopped) break;
      invoke(t, phase, capture);
    }
    Object.defineProperties(event, {
      currentTarget: { value: null, configurable: true },
      eventPhase: { value: 0, configurable: true },
    });
    return !event.defaultPrevented;
  }
}
