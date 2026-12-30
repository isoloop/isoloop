/*
 * Host calls (design §4.7): what an isolate asks of the page. DOM calls run
 * after every patch the isolate sent before them, in the compositor's frame,
 * so `measure` sees the layout those patches produce. `message-rules.ts` says
 * which are refused. It owns the canvases handed over and their observers.
 */
import type {
  CallResult,
  ErrorCode,
  Grants,
  HostMethod,
  HostToIsolate,
  Rect,
} from '@isoloop/protocol';
import type { Compositor } from '../render/compositor';
import type { Router } from '../router/router';
import { callProblem, canvasSide, scrollOptions } from './message-rules';

/** An isolate as this module sees it. The kernel owns it. */
export type CallSlot = {
  readonly manifest: {
    readonly id: string;
    readonly surface?: unknown;
    readonly grants?: Grants;
  };
  /** Its worker, `null` once that's gone. */
  readonly loaded: { post(msg: HostToIsolate, transfer?: Transferable[]): void } | null;
};

/** One isolate's host calls, over all its workers. */
export type HostCalls = {
  run(slot: CallSlot, re: string, method: HostMethod, args: unknown[]): void;
  /** Its worker is going: its canvases' sizes are of no use any more. */
  ended(): void;
};

/** @returns What makes the `HostCalls` of a new isolate. */
export function createHostCalls(
  compositor: Pick<Compositor, 'after'>,
  router: () => Router | undefined,
): () => HostCalls {
  return () => {
    /** Canvases handed over with `requestCanvas`; each goes once. */
    const canvases = new WeakSet<HTMLCanvasElement>();
    /** Resize observers on those canvases, disconnected when the worker goes. */
    const observers: ResizeObserver[] = [];

    return {
      run(slot, re, method, args) {
        const reply = (p: CallResult, transfer?: Transferable[]): void => {
          slot.loaded?.post({ v: 1, t: 'result', re, p }, transfer);
        };
        const fail = (code: ErrorCode, message: string): void => {
          reply({ ok: false, error: { code, message } });
        };
        const nav = router();
        const problem = callProblem(method, slot.manifest, nav !== undefined, args);
        if (problem) {
          fail(problem.code, problem.message);
          return;
        }
        const [first, opts] = args;
        if (method === 'navigate') {
          const { replace, state }: { replace?: unknown; state?: unknown } =
            typeof opts === 'object' && opts !== null ? opts : {};
          void nav
            ?.navigate(String(first), {
              replace: replace === true,
              from: slot.manifest.id,
              ...(state === undefined ? {} : { state }),
            })
            .then((r) => {
              if (r.ok) reply({ ok: true, value: r.value });
              else fail(r.code, r.message);
            });
          return;
        }
        compositor.after(slot.manifest.id, ({ host, bridge }) => {
          const el = typeof first === 'string' ? bridge.nodeFor?.(first) : undefined;
          if (method === 'requestCanvas') {
            const nodeId = String(first);
            if (!(el instanceof HTMLCanvasElement)) {
              fail('not_found', `requestCanvas: no rendered <canvas> ${JSON.stringify(nodeId)}`);
              return;
            }
            if (canvases.has(el)) {
              fail('invalid', 'requestCanvas: this canvas was already handed over');
              return;
            }
            const w = canvasSide(opts, 'width');
            const h = canvasSide(opts, 'height');
            if (w !== undefined) el.width = w;
            if (h !== undefined) el.height = h;
            const off = el.transferControlToOffscreen();
            canvases.add(el);
            // Its CSS size, as `resize` events (the first one comes at once).
            const watch = new ResizeObserver(([entry]) => {
              if (!entry || !slot.loaded) return;
              const { width, height } = entry.contentRect;
              slot.loaded.post({
                v: 1,
                t: 'event',
                p: {
                  type: 'resize',
                  target: nodeId,
                  currentTargets: [nodeId],
                  mods: { alt: false, ctrl: false, meta: false, shift: false },
                  width,
                  height,
                },
              });
            });
            watch.observe(el);
            observers.push(watch);
            reply({ ok: true, value: off }, [off]);
            return;
          }
          if (!el) {
            fail('not_found', `${method}: no rendered node ${JSON.stringify(first)}`);
            return;
          }
          if (method === 'measure') {
            const r = el.getBoundingClientRect();
            const base = host.getBoundingClientRect();
            const rect: Rect = {
              x: r.x - base.x,
              y: r.y - base.y,
              width: r.width,
              height: r.height,
            };
            reply({ ok: true, value: rect });
            return;
          }
          if (method === 'focus') {
            if (el instanceof HTMLElement || el instanceof SVGElement) el.focus();
          } else {
            el.scrollIntoView(scrollOptions(opts));
          }
          reply({ ok: true, value: null });
        });
      },

      ended() {
        for (const o of observers.splice(0)) o.disconnect();
      },
    };
  };
}
