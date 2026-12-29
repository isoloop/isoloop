// A bus that reports a fatal error is terminated before anything else runs
// (ADR 0007): the bus worker keeps its files' lock until then, so the next
// bus can take it only once this one is gone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { createBusController } from './controller';
import type { BusController } from './controller-types';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';

/** A stand-in bus that answers `boot` with a fatal error, with `code` when given. */
const failingBus = (code?: string): string =>
  URL.createObjectURL(
    new Blob(
      [
        `self.addEventListener('message', (e) => {
          if (e.data && e.data.t === 'boot')
            self.postMessage({ v: 1, t: 'error', p: { message: 'boot failed', fatal: true${
              code ? `, code: '${code}'` : ''
            } } });
        });`,
      ],
      { type: 'text/javascript' },
    ),
  );

const noop = (): void => {};
const controllers: BusController[] = [];
const RealWorker = globalThis.Worker;
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
  globalThis.Worker = RealWorker;
});

/** Starts a controller on `workerUrl`, logging each worker's spawn and terminate in order. */
function start(workerUrl: string) {
  const log: string[] = [];
  let n = 0;
  globalThis.Worker = class extends RealWorker {
    readonly #id: number;
    constructor(url: string | URL, opts?: WorkerOptions) {
      super(url, opts);
      this.#id = ++n;
      log.push(`spawn ${this.#id}`);
    }
    override terminate(): void {
      log.push(`terminate ${this.#id}`);
      super.terminate();
    }
  };
  const failed: string[] = [];
  const c = createBusController({
    workerUrl,
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: {
      ...DEFAULT_SUPERVISOR_CONFIG,
      maxRestarts: 1,
      backoff: { initialMs: 10, factor: 1, maxMs: 10 },
    },
    dev: false,
    events: {
      ready: noop,
      recovered: noop,
      degraded: noop,
      crash: noop,
      restart: noop,
      failed: (f) => failed.push(f.message),
      metrics: noop,
      reattach: noop,
      wake: noop,
      seed: noop,
      orphaned: noop,
    },
  });
  controllers.push(c);
  return { log, failed };
}

describe('bus worker: a fatal error terminates it', () => {
  it('without a code: terminated before the next bus starts', async () => {
    const { log, failed } = start(failingBus());
    // The second bus fails too, past the restart limit.
    await vi.waitUntil(() => failed.length > 0, { timeout: 2000 });
    expect(log).toEqual(['spawn 1', 'terminate 1', 'spawn 2', 'terminate 2']);
  });

  it('with a code: terminated, and no bus starts again', async () => {
    const { log, failed } = start(failingBus('contracts_invalid'));
    await vi.waitUntil(() => failed.length > 0, { timeout: 2000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(log).toEqual(['spawn 1', 'terminate 1']);
  });
});
