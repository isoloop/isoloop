/*
 * The host's own bus calls: `kernel.publish`, `request`, `tools`, `respond`,
 * `dropTopic`, `subscribe` and `watch`. They check what the page asks for, and
 * the bus controller does it. Only this module knows which topics the host answers.
 */
import {
  BusError,
  isSystemTopic,
  matchAny,
  type BusRecord,
  type CallError,
  type CallResult,
  type ErrorCode,
  type Grants,
  type OnView,
  type TypedRecord,
} from '@isoloop/protocol';
import { requestOptionsProblem, type AgentTool } from '../agents/agents';
import type { BusController } from '../bus/controller-types';
import type { IsolateState } from '../supervisor/machine';
import { DEFAULT_GRANTS } from './config-rules';
import type { Kernel } from './kernel-types';

/** `kernel.request`'s default timeout: the bus's (system design §6.3). */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** What every bus call says on a kernel without contracts. */
export const NO_BUS = 'No bus worker: KernelConfig.contracts is not set';

const refused = (code: ErrorCode, message: string): BusError => new BusError({ code, message });
export const noBus = (): BusError => refused('bus_unavailable', NO_BUS);
const systemTopic = (name: string): BusError =>
  refused('forbidden', `${name} belongs to the kernel`);

/** An isolate as this module sees it. The kernel owns it. */
export type AnsweringSlot = {
  readonly manifest: { readonly grants?: Grants };
  readonly sup: { readonly state: IsolateState };
};

export type BusCalls = {
  /** The kernel's methods, as the page gets them. */
  calls: Pick<
    Kernel,
    'publish' | 'request' | 'tools' | 'respond' | 'dropTopic' | 'subscribe' | 'watch'
  >;
  /** The kernel is gone: the host answers no topic any more. */
  end: () => void;
};

export function createBusCalls(
  controller: BusController | undefined,
  /** Contracts topics by name. */
  topics: ReadonlyMap<string, { readonly reply?: unknown }>,
  tools: readonly AgentTool[],
  slots: ReadonlyMap<string, AnsweringSlot>,
): BusCalls {
  /** Topics the host answers with `kernel.respond`, from the call until `off()` (ADR 0030). */
  const hostResponders = new Set<string>();

  /**
   * The host or an isolate could answer a request on `topic` (ADR 0018,
   * decision 6; ADR 0030, decision 5): the host responds to it, or an
   * isolate's grants let it subscribe and it isn't stopped or failed.
   * Stopped isolates leave `slots`, so only `failed` is left to rule out.
   */
  const hasResponder = (topic: string): boolean => {
    if (hostResponders.has(topic)) return true;
    for (const slot of slots.values()) {
      if (slot.sup.state === 'failed' || slot.sup.state === 'stopped') continue;
      if (matchAny((slot.manifest.grants ?? DEFAULT_GRANTS).subscribe, topic)) return true;
    }
    return false;
  };

  const bus = (): BusController => {
    if (!controller) throw noBus();
    return controller;
  };

  /** The bus, for a topic that can be requested; throws for any other. */
  const busFor = (name: string): BusController => {
    if (isSystemTopic(name)) throw systemTopic(name);
    const running = bus();
    const shape = topics.get(name);
    if (!shape) throw refused('unknown_topic', `unknown topic ${name}`);
    if (shape.reply === undefined) throw refused('not_requestable', `${name} has no reply schema`);
    return running;
  };

  const calls: BusCalls['calls'] = {
    async publish(topic, value, opts = {}) {
      if (isSystemTopic(topic.name)) throw systemTopic(topic.name);
      const r = await bus().publish(topic.name, opts.key, value);
      if (!r.ok) throw new BusError(r.error);
    },

    async request(topic, value, opts = {}) {
      const name = topic.name;
      const problem = requestOptionsProblem(opts);
      if (problem) throw refused('invalid', problem);
      const running = busFor(name);
      const { signal } = opts;
      const aborted = (): CallError => ({
        code: 'aborted',
        message: `The request on ${name} was aborted`,
      });
      if (signal?.aborted) throw new BusError(aborted());
      if (!hasResponder(name))
        throw refused(
          'no_responder',
          `Nothing can answer ${name}: no host responder, and no isolate with a subscribe grant for it is running or restarting`,
        );
      const timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
      const call = running.request(name, opts.key, value, {
        timeoutMs,
        ...(opts.via === undefined ? {} : { via: opts.via }),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      const stop = new Promise<CallResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            ok: false,
            error: { code: 'timeout', message: `No reply on ${name} within ${timeoutMs} ms` },
          });
        }, timeoutMs);
        onAbort = () => resolve({ ok: false, error: aborted() });
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      const r = await Promise.race([call.result, stop]);
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      if (!r.ok) {
        call.cancel();
        throw new BusError(r.error);
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated the reply against the topic's reply schema
      return r.value as never;
    },

    tools: () => tools,

    respond(topic, handler) {
      const name = topic.name;
      const running = busFor(name);
      if (hostResponders.has(name))
        throw refused('invalid', `${name} already has a host responder`);
      if (tools.some((t) => t.name === name))
        throw refused('invalid', `${name} is exposed to agents; answer it from an isolate`);
      hostResponders.add(name);
      const stop = running.respond(name, (r, signal) => {
        const req = r.req;
        if (!req) return undefined;
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated the value against the topic's schema
        const value = r.value as never;
        return handler(value, { id: req.id, from: req.from, via: req.via, key: r.key, signal });
      });
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        hostResponders.delete(name);
        stop();
      };
    },

    async dropTopic(name, opts) {
      const r = await bus().drop(name, opts?.force ?? false);
      if (!r.ok) throw new BusError(r.error);
    },

    subscribe(topic, fn, opts) {
      if (!controller) throw new Error(NO_BUS);
      return controller.subscribe({
        topic: topic.name,
        from: opts?.from ?? 'latest',
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated the value against the topic's schema
        fn: (r: BusRecord) => fn(r as TypedRecord<never>),
      });
    },

    watch(topic, onView, opts) {
      if (!controller) throw new Error(NO_BUS);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated every value against the topic's schema
      return controller.watch(topic.name, onView as OnView<unknown>, opts);
    },
  };

  return {
    calls,
    end() {
      hostResponders.clear();
    },
  };
}
