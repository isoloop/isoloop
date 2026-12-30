/* Pure: listed in packages/host/tsconfig.pure.json.
 * Which messages and host calls the kernel accepts from an isolate (design
 * §3, §4.7), and what it reads of their payloads, as functions over plain
 * data. `messages.ts` and `host-calls.ts` act on the answers.
 */
import type { CallError, ErrorCode, HostMethod } from '@isoloop/protocol';
import type { SupervisorInput } from '../supervisor/machine';
import type { VersionVerdict } from './version';

/**
 * What becomes of a message from `who`'s worker: handle it, end the worker,
 * count it as dropped, or (`undefined`) nothing. `holder` is the isolate that has `who`'s
 * id now, `closing` the one with that id whose worker was asked to shut down,
 * and `t` the message's type, `undefined` when this host doesn't know it.
 *
 * Takes its facts one by one: it runs for every message.
 */
export function messageFate<S>(
  who: S,
  holder: S | undefined,
  closing: S | undefined,
  t: string | undefined,
): 'handle' | 'end' | 'count' | undefined {
  // A stopped isolate whose id was spawned again only finishes shutting
  // down: what else it sends would reach the new isolate's surface.
  const late = holder !== undefined && holder !== who;
  // Only a worker asked to shut down, whatever its isolate does by now.
  if (t === 'bye') return late || closing === who ? 'end' : undefined;
  if (late) return undefined;
  return t === undefined ? 'count' : 'handle';
}

type Refused<K extends SupervisorInput['k']> = Omit<Extract<SupervisorInput, { k: K }>, 'at'>;

/** Why an isolate's `ready` is refused: its render format first, then its version. */
export function readyProblem(
  id: string,
  surface: boolean,
  fmt: string,
  /** The formats this host renders. */
  formats: readonly string[],
  version: () => VersionVerdict,
): Refused<'renderFmtMismatch'> | Refused<'versionMismatch'> | undefined {
  if (surface ? !formats.includes(fmt) : fmt !== 'none') {
    const speaks = surface ? formats.join(' or ') : "'none' (headless)";
    return {
      k: 'renderFmtMismatch',
      message: `The isolate renders ${JSON.stringify(fmt)}; this host speaks ${speaks}`,
    };
  }
  const verdict = version();
  if (verdict.ok) return undefined;
  return {
    k: 'versionMismatch',
    reason: verdict.reason,
    message: `"${id}" was ${verdict.message} (ADR 0012)`,
  };
}

/** A patch is applied only in the format the isolate reported in `ready`, and never from a headless one. */
export const patchAccepted = (
  reported: string | undefined,
  patch: { readonly fmt: string },
): boolean => reported !== undefined && reported !== 'none' && patch.fmt === reported;

const refused = (code: ErrorCode, message: string): CallError => ({ code, message });

/**
 * Why a host call is refused before it reaches the page, if it is. Reads of the
 * manifest only what the method needs, since a page can put getters there.
 */
export function callProblem(
  method: HostMethod,
  manifest: {
    readonly surface?: unknown;
    readonly grants?: { readonly navigate?: boolean | undefined } | undefined;
  },
  routing: boolean,
  args: readonly unknown[],
): CallError | undefined {
  switch (method) {
    case 'measure':
    case 'focus':
    case 'scrollIntoView':
    case 'requestCanvas': {
      if (!manifest.surface)
        return refused('no_surface', `${method}: a headless isolate has no surface (ADR 0008)`);
      const [nodeId] = args;
      return method === 'requestCanvas' && typeof nodeId !== 'string'
        ? refused('not_found', 'requestCanvas: not a rendered node')
        : undefined;
    }
    case 'navigate': {
      // Checked in the runtime too; the kernel is the one that counts (ADR 0002).
      if (manifest.grants?.navigate !== true)
        return refused('forbidden', 'navigate: this isolate has no navigate grant (ADR 0002)');
      if (!routing)
        return refused('routing_disabled', 'navigate: routing is off (KernelConfig.routing)');
      const [href] = args;
      return typeof href === 'string'
        ? undefined
        : refused('invalid', 'navigate: href must be a string');
    }
    default:
      return refused('unsupported', `Unknown host method ${JSON.stringify(method)}`);
  }
}

/** Stylesheet texts from a patch; anything else is ignored. Capped so one patch can't flood the root. */
export function stylesOf(x: unknown): string[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const texts = x.filter((t): t is string => typeof t === 'string').slice(0, 64);
  return texts.length > 0 ? texts : undefined;
}

/** Head tags from a patch: short tag names only, at most 8. */
export function headOf(x: unknown): string[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const tags = x
    .filter((t): t is string => typeof t === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(t))
    .slice(0, 8);
  return tags.length > 0 ? tags : undefined;
}

/** A canvas side from `requestCanvas`'s size: a positive integer up to 16,384, or nothing. */
export function canvasSide(size: unknown, k: 'width' | 'height'): number | undefined {
  const v: unknown = typeof size === 'object' && size !== null ? Reflect.get(size, k) : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 16_384 ? v : undefined;
}

type Position = 'start' | 'center' | 'end' | 'nearest';

/** `scrollIntoView` options from an isolate, keeping only what the DOM accepts. */
export function scrollOptions(x: unknown): {
  behavior?: 'auto' | 'instant' | 'smooth';
  block?: Position;
  inline?: Position;
} {
  const out: ReturnType<typeof scrollOptions> = {};
  if (typeof x !== 'object' || x === null) return out;
  const pick = <T extends string>(k: string, ok: readonly T[]): T | undefined => {
    const v: unknown = Reflect.get(x, k);
    return ok.find((o) => o === v);
  };
  const positions = ['start', 'center', 'end', 'nearest'] as const;
  const behavior = pick('behavior', ['auto', 'instant', 'smooth'] as const);
  const block = pick('block', positions);
  const inline = pick('inline', positions);
  if (behavior) out.behavior = behavior;
  if (block) out.block = block;
  if (inline) out.inline = inline;
  return out;
}
