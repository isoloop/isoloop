/*
 * What the kernel does with each message from an isolate's worker (design
 * §3), as `message-rules.ts` accepts it. Only this module writes what the
 * messages say of an isolate: its slot's `fmt`, `idle`, `dropped`,
 * `warnedHold` and `warnedHead`. Nothing here is made per isolate: a pool's
 * messages go past every member.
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
  /** The render format the isolate reported in `ready`; patches in any other are dropped. */
  fmt: string | undefined;
  /** From the last beat: what suspension needs to know. */
  idle: IdleReport | undefined;
  dropped: number;
  warnedHold: boolean;
  /** `dev`: already warned that this isolate renders into `document.head`. */
  warnedHead: boolean;
};

export type Messages<S extends MessageSlot> = {
  /** A message from the isolate's present worker. */
  take(slot: S, msg: unknown): void;
  /** It gets a new worker: what the last one said no longer holds. */
  started(slot: S): void;
  /** Messages dropped so far. */
  dropped(slot: S): number;
};

/** The payload of one kind of message. */
type Said<T extends IsolateToHost['t']> = Extract<IsolateToHost, { t: T }>['p'];

export function createMessages<S extends MessageSlot>(o: {
  config: Pick<KernelConfig, 'dev' | 'workers'>;
  /** The isolates by id, and those whose worker is shutting down. */
  slots: ReadonlyMap<string, S>;
  closing: ReadonlyMap<string, S>;
  compositor: Pick<Compositor, 'enqueue'>;
  loader: Pick<Loader, 'entryDenied'>;
  calls: Pick<HostCalls, 'run'>;
  feed: (slot: S, input: SupervisorInput) => void;
  terminate: (slot: S) => void;
  /** Tells whoever listens of a beat the supervisor has had. */
  beat: (slot: S, id: string, lagMs: number, at: number) => void;
}): Messages<S> {
  const { config, slots, closing, compositor, loader, calls, feed, terminate } = o;
  /** Set once the marked bootstrap URL turned out not to be the tiny entry. */
  let entryWarned = false;

  const ready = (slot: S, id: string, p: Said<'ready'>): void => {
    const fmt = p.renderFmt;
    const problem = readyProblem(id, Boolean(slot.manifest.surface), fmt, SURFACE_FMTS, () =>
      checkRequires(p.requires),
    );
    if (problem) {
      feed(slot, { ...problem, at: now() });
      return;
    }
    slot.fmt = fmt;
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
    if (config.dev && !slot.warnedHold && p.idle?.holds.some((h) => h.ageMs > 10 * 60_000)) {
      slot.warnedHold = true;
      console.warn(
        `[isoloop] "${id}" has held keepAwake() for over 10 minutes; it can't be suspended (ADR 0001).`,
      );
    }
    const at = now();
    feed(slot, { k: 'beat', at, lagMs: p.lagMs });
    o.beat(slot, id, p.lagMs, at);
  };

  return {
    take(slot, msg) {
      const id = slot.manifest.id;
      const known = isIsolateToHost(msg) ? msg : undefined;
      const fate = messageFate(slot, slots.get(id), closing.get(id), known?.t);
      if (fate === 'end') terminate(slot);
      if (fate === 'count') slot.dropped++;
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
          if (patchAccepted(slot.fmt, p)) compositor.enqueue(id, p.batch, stylesOf(p.styles));
          else slot.dropped++;
          const tags = config.dev && !slot.warnedHead ? headOf(p.head) : undefined;
          if (!tags) return;
          slot.warnedHead = true;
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
          if (known.id === undefined) slot.dropped++;
          else calls.run(slot, known.id, known.p.method, known.p.args);
          return;
        case 'bye':
        // `messageFate` never lets it get here.
      }
    },

    started(slot) {
      slot.fmt = undefined;
      slot.idle = undefined;
    },

    dropped: (slot) => slot.dropped,
  };
}
