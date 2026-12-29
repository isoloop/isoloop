// A stand-in bus worker that logs every message it gets on a BroadcastChannel
// and delivers the records a test sends it, a controller on it, and the
// helpers of the `controller-*.test.ts` files that drive it.
import type { BusRecord } from '@isoloop/protocol';
import { vi } from 'vitest';
import list from '../src/__fixtures__/respond-contracts';
import { createBusController } from '../src/bus/controller';
import type { BusController } from '../src/bus/controller-types';
import { DEFAULT_SUPERVISOR_CONFIG } from '../src/supervisor/machine';

export const LOG = 'isoloop-test-respond';
export const CMD = 'isoloop-test-respond:cmd';
export const TOPIC = 'respond.page.v1';
/** The stand-in bus confirms a subscribe to these topics only when a test releases them. */
export const HELD = 'respond.saved.v1';
export const HELD_TOO = 'respond.tool.v1';
/** The stand-in bus refuses a subscribe to this topic, when a test releases it. */
export const REFUSED = 'respond.refused.v1';

export const scriptedBus: string = URL.createObjectURL(
  new Blob(
    [
      `const log = new BroadcastChannel(${JSON.stringify(LOG)});
      const cmd = new BroadcastChannel(${JSON.stringify(CMD)});
      const ports = new Map();
      self.addEventListener('message', (e) => {
        const m = e.data;
        if (!m) return;
        if (m.t === 'attach') {
          const { isolateId, reattach, port } = m.p;
          log.postMessage({ t: 'attach', id: isolateId, reattach: reattach === true });
          ports.set(isolateId, port);
          port.onmessage = (ev) => {
            const d = ev.data;
            log.postMessage({ on: isolateId, t: d.t, p: d.p });
            const answer = () => port.postMessage({ v: 1, t: 'result', re: d.id, p: { ok: true, value: null } });
            if (d.id === undefined) return;
            if (d.t === 'subscribe' && ${JSON.stringify([HELD, HELD_TOO])}.includes(d.p.topic)) held.push(answer);
            else if (d.t === 'subscribe' && d.p.topic === ${JSON.stringify(REFUSED)}) held.push(() => port.postMessage({ v: 1, t: 'result', re: d.id, p: { ok: false, error: { code: 'forbidden', message: 'refused: subscribe' } } }));
            else if (d.t === 'reply' && refuse) port.postMessage({ v: 1, t: 'result', re: d.id, p: { ok: false, error: { code: refuse, message: 'refused: ' + refuse } } });
            else if (d.t === 'reply' && holdReplies) held.push(answer);
            else answer();
          };
          return;
        }
        log.postMessage({ t: m.t, p: m.t === 'detach' ? m.p : m.t === 'request' ? { topic: m.p.topic, value: m.p.value } : undefined });
        if (m.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: {} });
      });
      const held = [];
      let holdReplies = false;
      let refuse;
      cmd.onmessage = (e) => {
        if (e.data.holdReplies) holdReplies = true;
        else if (e.data.refuse) refuse = e.data.refuse;
        else if (e.data.release) for (const answer of held.splice(0)) answer();
        else ports.get(e.data.to)?.postMessage(e.data.msg);
      };`,
    ],
    { type: 'text/javascript' },
  ),
);

export type Logged = {
  t: string;
  id?: string;
  on?: string;
  reattach?: boolean;
  p?: Record<string, unknown>;
};

export const noop = (): void => {};
export const controllers: BusController[] = [];
export const channels: BroadcastChannel[] = [];
/** Each file that imports this runs it in its own `afterEach`. */
export function cleanUp(): void {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const c of controllers.splice(0)) c.destroy();
  for (const ch of channels.splice(0)) ch.close();
}

/** A controller on the stand-in bus, what that bus got, and what a test tells it. */
type Setup = {
  c: BusController;
  log: Logged[];
  deliver: (to: string, seq: number, records: BusRecord[]) => void;
  connId: () => Promise<string>;
  release: () => void;
  holdReplies: () => void;
  refuseReplies: (code: string) => void;
  ready: () => number;
};

export async function setup(
  o: { commitIntervalMs?: number; before?: (c: BusController) => void } = {},
): Promise<Setup> {
  let ready = 0;
  const log: Logged[] = [];
  const ch = new BroadcastChannel(LOG);
  ch.addEventListener('message', (e: MessageEvent<Logged>) => log.push(e.data));
  const cmd = new BroadcastChannel(CMD);
  channels.push(ch, cmd);
  const c = createBusController({
    workerUrl: scriptedBus,
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: {
      ...DEFAULT_SUPERVISOR_CONFIG,
      backoff: { ...DEFAULT_SUPERVISOR_CONFIG.backoff, initialMs: 20 },
    },
    hostLagMs: () => 0,
    dev: false,
    commitIntervalMs: o.commitIntervalMs ?? 0,
    events: {
      ready: () => {
        ready++;
      },
      recovered: noop,
      degraded: noop,
      crash: noop,
      restart: noop,
      failed: noop,
      metrics: noop,
      reattach: noop,
      wake: noop,
      seed: noop,
      orphaned: noop,
    },
  });
  controllers.push(c);
  o.before?.(c);
  await vi.waitUntil(() => ready === 1);
  /** Delivers `records` to connection `to` as one `deliver`. */
  const deliver = (to: string, seq: number, records: BusRecord[]): void => {
    cmd.postMessage({ to, msg: { v: 1, t: 'deliver', p: { topic: TOPIC, records, seq } } });
  };
  const connId = async (): Promise<string> => {
    await vi.waitUntil(() => log.some((l) => l.t === 'subscribe' && l.p?.topic === TOPIC));
    const id = log.find((l) => l.t === 'subscribe' && l.p?.topic === TOPIC)?.on;
    if (id === undefined) throw new Error('no respond connection');
    return id;
  };
  /** Confirms every subscribe to `HELD`, and every reply, the bus is holding. */
  const release = (): void => {
    cmd.postMessage({ release: true });
  };
  /** From now on the stand-in bus answers a `reply` only on `release()`. */
  const holdReplies = (): void => {
    cmd.postMessage({ holdReplies: true });
  };
  /** From now on the stand-in bus refuses every `reply` with `code`. */
  const refuseReplies = (code: string): void => {
    cmd.postMessage({ refuse: code });
  };
  return { c, log, deliver, connId, release, holdReplies, refuseReplies, ready: () => ready };
}

export const req = (offset: number, n: number = offset): BusRecord => ({
  offset,
  value: { n },
  ts: Date.now(),
  producer: 'host',
  req: { from: 'host', id: `r${offset}` },
});

export const tick = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}

/** The handler failures `kernel.respond` logged. */
export const handlerLogs = (error: { mock: { calls: unknown[][] } }): string[] =>
  error.mock.calls.map((call) => String(call[0])).filter((m) => m.includes('handler threw'));
