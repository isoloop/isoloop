/*
 * Owns every surface and is the only code that writes to them (design §4.4).
 * One rAF per frame applies queued batches round-robin across isolates,
 * starting at a rotating index, while the frame budget lasts. The first batch
 * of a frame always applies, so a frame does at most budget + one batch of
 * work (I8). Batches are never split; leftovers roll to the next frame. Each surface is an <iso-surface> shadow host with the kernel's
 * stylesheets adopted, and a shell the isolate can't touch: a busy overlay
 * and a fallback slot, kept across restarts.
 */
import type { SerializedEvent } from '@isoloop/protocol';
import type { HostRenderBridge } from './bridge';

/** One isolate's surface, as the compositor sees it: `IsolateSnapshot.surface`. */
export type SurfaceStats = {
  /** Batches waiting for a frame. */
  queued: number;
  /** Batches applied since the surface was made. */
  applied: number;
  /** Batches the bridge refused as malformed. */
  rejected: number;
  /** Batches dropped unapplied by a restart. */
  dropped: number;
  /** Milliseconds spent applying this isolate's batches in the last frame it had work. */
  lastFrameMs: number;
};

/** DOM work per frame when `frameBudgetMs` isn't given, in ms (design §9). */
export const DEFAULT_FRAME_BUDGET_MS = 8;

export type CompositorOptions = {
  /** Adopted into every surface's shadow root. */
  styles?: readonly CSSStyleSheet[];
  /** DOM work per frame, in ms. Default 8 (design §9). */
  frameBudgetMs?: number;
  /** For tests: a fake clock and frame scheduler. */
  now?: () => number;
  requestFrame?: (fn: () => void) => void;
  /**
   * Called when the compositor starts (`start`) and stops (`end`) writing to
   * surfaces, around every frame and every other change it makes. The I1 test
   * hook (`kernel.debug.onSurfaceWrite`): any write outside these is a bug.
   */
  onWrite?: (phase: 'start' | 'end') => void;
};

/** What a failed isolate's fallback is given to show. */
export type FallbackInfo = {
  /** The isolate's id. */
  id: string;
  /** Why it failed: the last crash's `CrashReason`. */
  reason: string;
  /** The last crash's message. */
  message: string;
  /**
   * Respawns the isolate and clears both of its restart counts, as
   * `kernel.restart(id)` does.
   */
  respawn: () => void;
};

/**
 * Renders a failed isolate's fallback into `slot`, an element in the surface's
 * shadow root that the compositor empties when the fallback is hidden.
 */
export type FallbackRender = (slot: HTMLElement, info: FallbackInfo) => void;

const SHELL_CSS = `
:host { display: block; position: relative; }
.iso-busy, .iso-fallback { position: absolute; inset: 0; z-index: 2147483647; }
.iso-busy { cursor: progress; background: rgb(128 128 128 / 0.25); }
.iso-busy::after {
  content: 'Not responding…'; position: absolute; top: 0.5em; right: 0.5em;
  padding: 0.2em 0.5em; border-radius: 0.3em; font: 12px/1.4 system-ui, sans-serif;
  color: #fff; background: rgb(0 0 0 / 0.6);
}
.iso-fallback { overflow: auto; padding: 1em; background: Canvas; color: CanvasText; font: 14px/1.4 system-ui, sans-serif; }
.iso-busy[hidden], .iso-fallback[hidden] { display: none; }
`;

let shellSheet: CSSStyleSheet | undefined;
const shell = (): CSSStyleSheet => {
  if (!shellSheet) {
    shellSheet = new CSSStyleSheet();
    shellSheet.replaceSync(SHELL_CSS);
  }
  return shellSheet;
};

export const defaultFallback: FallbackRender = (slot, info) => {
  const title = document.createElement('strong');
  title.textContent = `"${info.id}" stopped working`;
  const detail = document.createElement('p');
  detail.textContent = info.message;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Retry';
  retry.addEventListener('click', info.respawn);
  slot.append(title, detail, retry);
};

export interface Compositor {
  /** Creates the surface for an isolate inside `target`. */
  attach(
    id: string,
    target: Element,
    bridge: HostRenderBridge,
    send: (e: SerializedEvent) => void,
  ): void;
  /** Queues a batch; `styles` are adopted into the shadow root just before it applies (design §4.8). */
  enqueue(id: string, batch: unknown, styles?: readonly string[]): void;
  /**
   * Runs `fn` in a frame, once every batch queued before it has applied
   * (host calls, design §4.7). Dropped with the queue on restart or stop.
   */
  after(id: string, fn: (surface: { host: HTMLElement; bridge: HostRenderBridge }) => void): void;
  /** Drops the queue and the surface's content, keeps the surface (restart). */
  reset(id: string, bridge: HostRenderBridge): void;
  /** Removes the surface (stop). */
  detach(id: string): void;
  /**
   * Suspension (ADR 0001): replaces the live tree with an inert copy of its
   * last frame and unmounts the bridge. The copy stays until the first batch
   * after the next `reset` applies.
   */
  freeze(id: string): void;
  /** The `<iso-surface>` element, for visibility tracking. */
  host(id: string): HTMLElement | undefined;
  /** Shows or hides the busy overlay. */
  busy(id: string, on: boolean): void;
  /** Shows the fallback, rendered by `render`, or hides it with `null`. */
  fallback(id: string, info: FallbackInfo | null, render?: FallbackRender): void;
  stats(id: string): SurfaceStats | undefined;
}

type Queued =
  | { k: 'batch'; batch: unknown; styles?: readonly string[] }
  | { k: 'call'; fn: (surface: { host: HTMLElement; bridge: HostRenderBridge }) => void };

type Surface = {
  host: HTMLElement;
  shadow: ShadowRoot;
  busy: HTMLElement;
  fallback: HTMLElement;
  bridge: HostRenderBridge;
  send: (e: SerializedEvent) => void;
  queue: Queued[];
  applied: number;
  rejected: number;
  dropped: number;
  lastFrameMs: number;
  /** The isolate's own stylesheets, after the shell and the kernel's. */
  sheets: CSSStyleSheet[];
  /** The frozen last frame of a suspended isolate. */
  snapshot: HTMLElement | undefined;
};

export function createCompositor(opts: CompositorOptions = {}): Compositor {
  const {
    styles = [],
    frameBudgetMs = DEFAULT_FRAME_BUDGET_MS,
    now = () => performance.now(),
    requestFrame = (fn: FrameRequestCallback) => {
      requestAnimationFrame(fn);
    },
  } = opts;
  const surfaces = new Map<string, Surface>();
  let scheduled = false;
  let rotate = 0;

  // Nested sections (a fallback render inside a frame) report once.
  let depth = 0;
  const { onWrite } = opts;
  const writing = <A extends unknown[]>(fn: (...args: A) => void) =>
    onWrite
      ? (...args: A): void => {
          if (depth++ === 0) onWrite('start');
          try {
            fn(...args);
          } finally {
            if (--depth === 0) onWrite('end');
          }
        }
      : fn;

  const frame = writing((): void => {
    scheduled = false;
    const order = [...surfaces.values()];
    if (order.length === 0) return;
    const start = rotate++ % order.length;
    const frameStart = now();
    const spent = new Map<Surface, number>();
    let appliedAny = false;
    // Round-robin, one batch per isolate per round, so a chatty isolate can't
    // use up the budget before the others get a turn.
    for (let progress = true; progress;) {
      progress = false;
      for (let i = 0; i < order.length; i++) {
        const s = order[(start + i) % order.length];
        if (!s) continue;
        // Calls waiting at the head run as soon as their isolate's turn comes.
        for (let q = s.queue[0]; q?.k === 'call'; q = s.queue[0]) {
          s.queue.shift();
          q.fn({ host: s.host, bridge: s.bridge });
        }
        const next = s.queue[0];
        if (!next) continue;
        if (appliedAny && now() - frameStart >= frameBudgetMs) {
          schedule();
          finish(spent);
          return;
        }
        s.queue.shift();
        const t0 = now();
        if (next.k === 'batch' && next.styles?.length) adopt(s, next.styles);
        if (next.k === 'batch' && s.bridge.apply(next.batch)) {
          s.applied++;
          s.snapshot?.remove();
          s.snapshot = undefined;
        } else s.rejected++;
        spent.set(s, (spent.get(s) ?? 0) + now() - t0);
        appliedAny = true;
        progress = true;
      }
    }
    finish(spent);
  });

  const finish = (spent: Map<Surface, number>): void => {
    for (const [s, ms] of spent) s.lastFrameMs = ms;
  };

  /** Isolate CSS lives in the shadow root only, so it can't leak out; host tokens inherit in as custom properties. */
  const adopt = (s: Surface, texts: readonly string[]): void => {
    for (const text of texts) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      s.sheets.push(sheet);
    }
    s.shadow.adoptedStyleSheets = [shell(), ...styles, ...s.sheets];
  };

  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    requestFrame(frame);
  };

  return {
    attach: writing<Parameters<Compositor['attach']>>((id, target, bridge, send) => {
      const host = document.createElement('iso-surface');
      host.dataset['isolateId'] = id;
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.adoptedStyleSheets = [shell(), ...styles];
      const busy = document.createElement('div');
      busy.className = 'iso-busy';
      busy.hidden = true;
      const fallback = document.createElement('div');
      fallback.className = 'iso-fallback';
      fallback.setAttribute('role', 'alert');
      fallback.hidden = true;
      shadow.append(busy, fallback);
      target.append(host);
      bridge.mount(shadow, send);
      surfaces.set(id, {
        host,
        shadow,
        busy,
        fallback,
        bridge,
        send,
        queue: [],
        applied: 0,
        rejected: 0,
        dropped: 0,
        lastFrameMs: 0,
        sheets: [],
        snapshot: undefined,
      });
    }),

    freeze: writing<Parameters<Compositor['freeze']>>((id) => {
      const s = surfaces.get(id);
      if (!s) return;
      s.snapshot?.remove();
      const snap = document.createElement('div');
      snap.className = 'iso-snapshot';
      snap.style.display = 'contents';
      snap.inert = true;
      for (const n of s.shadow.childNodes) {
        if (n !== s.busy && n !== s.fallback) snap.append(n.cloneNode(true));
      }
      s.dropped += s.queue.filter((q) => q.k === 'batch').length;
      s.queue.length = 0;
      s.bridge.unmount();
      s.shadow.append(snap);
      s.snapshot = snap;
    }),

    host(id) {
      return surfaces.get(id)?.host;
    },

    enqueue(id, batch, sheetTexts) {
      const s = surfaces.get(id);
      if (!s) return;
      s.queue.push(
        sheetTexts?.length ? { k: 'batch', batch, styles: sheetTexts } : { k: 'batch', batch },
      );
      schedule();
    },

    after(id, fn) {
      const s = surfaces.get(id);
      if (!s) return;
      s.queue.push({ k: 'call', fn });
      schedule();
    },

    reset: writing<Parameters<Compositor['reset']>>((id, bridge) => {
      const s = surfaces.get(id);
      if (!s) return;
      s.dropped += s.queue.filter((q) => q.k === 'batch').length;
      s.queue.length = 0;
      s.sheets = [];
      s.shadow.adoptedStyleSheets = [shell(), ...styles];
      s.bridge.unmount();
      s.bridge = bridge;
      bridge.mount(s.shadow, s.send);
    }),

    detach: writing<Parameters<Compositor['detach']>>((id) => {
      const s = surfaces.get(id);
      if (!s) return;
      s.bridge.unmount();
      s.host.remove();
      surfaces.delete(id);
    }),

    busy: writing<Parameters<Compositor['busy']>>((id, on) => {
      const s = surfaces.get(id);
      if (s) s.busy.hidden = !on;
    }),

    fallback: writing<Parameters<Compositor['fallback']>>((id, info, render = defaultFallback) => {
      const s = surfaces.get(id);
      if (!s) return;
      s.fallback.replaceChildren();
      s.fallback.hidden = info === null;
      if (info) render(s.fallback, info);
    }),

    stats(id) {
      const s = surfaces.get(id);
      return (
        s && {
          queued: s.queue.filter((q) => q.k === 'batch').length,
          applied: s.applied,
          rejected: s.rejected,
          dropped: s.dropped,
          lastFrameMs: s.lastFrameMs,
        }
      );
    },
  };
}
