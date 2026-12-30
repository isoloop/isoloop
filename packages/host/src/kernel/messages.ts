/*
 * What the kernel does with each message from an isolate's worker (design
 * §3), as `message-rules.ts` accepts it. It owns what the messages say about
 * an isolate: its render format, its last idle report and its dropped count.
 */
import { isIsolateToHost, type IdleReport, type IsolateToHost } from '@isoloop/protocol';
import type { Compositor } from '../render/compositor';
import { ISOLOOP_DOM_FMT } from '../render/isoloop-dom';
import type { SupervisorInput } from '../supervisor/machine';
import type { CallSlot, HostCalls } from './host-calls';
import type { KernelConfig } from './kernel-types';
import { ENTRY_MARK, type Loader } from './loader';
import { headOf, messageFate, patchAccepted, readyProblem, stylesOf } from './message-rules';
import { checkRequires } from './version';

/** Render formats a host accepts in `ready` for an isolate with a surface (ADR 0011: exact match). */
const SURFACE_FMTS: readonly string[] = [ISOLOOP_DOM_FMT];

const now = (): number => performance.now();

/** An isolate as this module sees it. The kernel owns it. */
export type MessageSlot = CallSlot & {
  readonly loaded: { readonly pool: string | undefined } | null;
  readonly calls: HostCalls;
  /** From the last beat: what suspension needs to know. Only this module writes it. */
  idle: IdleReport | undefined;
};

/** What one isolate's messages said, over all its workers. */
export type Inbox<S extends MessageSlot> = {
  /** A message from the isolate's present worker. */
  take(slot: S, msg: unknown): void;
  /** It gets a new worker: what the last one said no longer holds. */
  started(slot: S): void;
  /** Messages dropped so far. */
  dropped(): number;
};

/** The payload of one kind of message. */
type Said<T extends IsolateToHost['t']> = Extract<IsolateToHost, { t: T }>['p'];

/** @returns What makes the `Inbox` of a new isolate. */
export function createMessages<S extends MessageSlot>(o: {
  config: Pick<KernelConfig, 'dev' | 'workers'>;
  /** The isolates by id, and those whose worker is shutting down. */
  slots: ReadonlyMap<string, S>;
  closing: ReadonlyMap<string, S>;
  compositor: Pick<Compositor, 'enqueue'>;
  loader: Pick<Loader, 'entryDenied'>;
  feed: (slot: S, input: SupervisorInput) => void;
  terminate: (slot: S) => void;
  /** Tells whoever listens of a beat the supervisor has had. */
  beat: (slot: S, id: string, lagMs: number, busyMs: number | undefined, at: number) => void;
}): () => Inbox<S> {
  const { config, slots, closing, compositor, loader, feed, terminate } = o;
  /** Set once the marked bootstrap URL turned out not to be the tiny entry. */
  let entryWarned = false;

  return () => {
    /** The render format the isolate reported in `ready`; patches in any other are dropped. */
    let format: string | undefined;
    let dropped = 0;
    let warnedHold = false;
    /** `dev`: already warned that this isolate renders into `document.head`. */
    let warnedHead = false;

    const ready = (slot: S, id: string, p: Said<'ready'>): void => {
      const fmt = p.renderFmt;
      const problem = readyProblem(id, Boolean(slot.manifest.surface), fmt, SURFACE_FMTS, () =>
        checkRequires(p.requires),
      );
      if (problem) {
        feed(slot, { ...problem, at: now() });
        return;
      }
      format = fmt;
      const boot = config.workers.isolateBootstrap;
      if (p.entry !== true && boot.endsWith(ENTRY_MARK) && !entryWarned) {
        // Marked as the tiny entry, but it isn't: stop giving workers fragments.
        entryWarned = true;
        loader.entryDenied(boot);
        console.warn(
          `Isoloop: workers.isolateBootstrap ends in ${ENTRY_MARK} but doesn't start @isoloop/runtime/worker; memory per isolate is off (ADR 0020)`,
        );
      }
      feed(slot, { k: 'ready', at: now() });
    };

    const beat = (slot: S, id: string, p: Said<'beat'>): void => {
      slot.idle = slot.loaded?.pool === undefined ? p.idle : p.members?.[id];
      if (config.dev && !warnedHold && p.idle?.holds.some((h) => h.ageMs > 10 * 60_000)) {
        warnedHold = true;
        console.warn(
          `[isoloop] "${id}" has held keepAwake() for over 10 minutes; it can't be suspended (ADR 0001).`,
        );
      }
      const at = now();
      feed(slot, { k: 'beat', at, lagMs: p.lagMs });
      o.beat(slot, id, p.lagMs, slot.idle?.busyMs, at);
    };

    return {
      take(slot, msg) {
        const id = slot.manifest.id;
        const known = isIsolateToHost(msg) ? msg : undefined;
        const fate = messageFate(slot, slots.get(id), closing.get(id), known?.t);
        if (fate === 'end') terminate(slot);
        if (fate === 'count') dropped++;
        if (fate !== 'handle' || !known) return;
        switch (known.t) {
          case 'ready':
            ready(slot, id, known.p);
            return;
          case 'beat':
            beat(slot, id, known.p);
            return;
          case 'patch': {
            const { p } = known;
            if (patchAccepted(format, p)) compositor.enqueue(id, p.batch, stylesOf(p.styles));
            else dropped++;
            const tags = config.dev && !warnedHead ? headOf(p.head) : undefined;
            if (!tags) return;
            warnedHead = true;
            console.warn(
              `[isoloop] "${id}" put ${tags.map((t) => `<${t}>`).join(', ')} into document.head; Isoloop doesn't render an isolate's head, so it stays in the worker (M3a).`,
            );
            return;
          }
          case 'error':
            feed(slot, {
              k: 'error',
              at: now(),
              fatal: known.p.fatal,
              message: known.p.message,
            });
            return;
          case 'call':
            if (known.id === undefined) dropped++;
            else slot.calls.run(slot, known.id, known.p.method, known.p.args);
            return;
          case 'bye':
          // `messageFate` never lets it get here.
        }
      },

      started(slot) {
        format = undefined;
        slot.idle = undefined;
      },

      dropped: () => dropped,
    };
  };
}
