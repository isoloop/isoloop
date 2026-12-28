/// <reference lib="dom" />
import { expect, test, type Page } from '@playwright/test';
import { HARNESS, ISOLATES_CORS } from './servers';

// Where subscriptions start after the bus worker restarts (ADR 0007, step 3),
// in all three engines: one that was running misses nothing published
// meanwhile, a new one starts at its `from`.

const FEED = 'feed.v1';
const SAVED = 'saved.v1';

type Got = Record<string, unknown[]>;
declare global {
  interface Window {
    restarts: {
      /** What each `isolate topic` got, `reset` included; the host's own under `host topic`. */
      got: Got;
      degraded: string[];
      /** Resolves at the next `bus:ready`. */
      ready(): Promise<void>;
      /** Tells an isolate to subscribe or publish, and waits until it has. */
      tell(
        to: string,
        cmd: {
          subscribe?: Record<string, string>;
          /** Keeps its thread busy that long after subscribing. */
          busyMs?: number;
          publish?: string;
          values?: unknown[];
        },
      ): Promise<void>;
      /** Spawns an isolate that subscribes to each topic given, and waits until it has. */
      spawn(id: string, subscribe?: Record<string, string>): Promise<void>;
    };
  }
}

async function boot(page: Page, killAfterMs?: number): Promise<void> {
  await page.goto(HARNESS);
  await expect(page.locator('body[data-ready]')).toBeAttached();
  await page.evaluate(
    async ({ base, limit }) => {
      const kernel = await window.harness.createBusKernel(
        new URL('contracts.js', base).href,
        limit === undefined
          ? {}
          : { heartbeat: { everyMs: 100, blockedAfterMs: 500, killAfterMs: limit } },
      );
      window.kernel = kernel;
      const got: Got = {};
      const degraded: string[] = [];
      kernel.on('bus:durability_degraded', (e) => degraded.push(e.reason));
      const channel = new BroadcastChannel('reader');
      const heard = (id: string, what: string): Promise<void> =>
        new Promise((resolve) => {
          const on = (e: MessageEvent<{ id: string; got: unknown }>): void => {
            if (e.data.id !== id || e.data.got !== what) return;
            channel.removeEventListener('message', on);
            resolve();
          };
          channel.addEventListener('message', on);
        });
      channel.addEventListener(
        'message',
        (e: MessageEvent<{ id: string; topic: string; got: unknown }>) => {
          if (e.data.topic !== '') (got[`${e.data.id} ${e.data.topic}`] ??= []).push(e.data.got);
        },
      );
      window.restarts = {
        got,
        degraded,
        ready: () =>
          new Promise((resolve) => {
            const off = kernel.on('bus:ready', () => {
              off();
              resolve();
            });
          }),
        async tell(to, cmd) {
          const done = heard(to, 'done');
          channel.postMessage({ to, ...cmd });
          await done;
        },
        async spawn(id, subscribe = {}) {
          const up = heard(id, 'up');
          kernel.spawn({
            id,
            src: new URL('reader.js', base).href,
            grants: { publish: ['*'], subscribe: ['*'] },
            config: { subscribe },
          });
          await up;
        },
      };
      await window.restarts.ready();
    },
    { base: ISOLATES_CORS, limit: killAfterMs },
  );
}

/** The records among what one subscription got, in order of value. */
const records = async (page: Page, sub: string): Promise<unknown[]> => {
  const values = ((await got(page))[sub] ?? []).filter((v) => typeof v === 'number');
  values.sort((x, y) => x - y);
  return values;
};

const got = (page: Page): Promise<Got> => page.evaluate(() => window.restarts.got);

test('subscriptions from latest get what is published while a crashed bus restarts', async ({
  page,
}) => {
  await boot(page);
  await page.evaluate(
    async ({ feed, saved }) => {
      const { kernel, restarts } = window;
      for (const name of [feed, saved]) {
        restarts.got[`host ${name}`] = [];
        kernel.subscribe({ name }, (r) => restarts.got[`host ${name}`]?.push(r.value));
      }
      // P publishes too; it starts before one subscriber and after the other.
      await restarts.spawn('A', { [feed]: 'latest', [saved]: 'latest' });
      await restarts.spawn('P');
      await restarts.spawn('Z', { [feed]: 'latest', [saved]: 'latest' });
      await Promise.all([feed, saved].map((name) => kernel.publish({ name }, 1)));
      // Past the commit interval, so 1 is committed on the persistent topic.
      await new Promise((r) => setTimeout(r, 500));

      const ready = restarts.ready();
      kernel.debug.crashBus();
      const sent = [feed, saved].flatMap((name) => [2, 3].map((v) => kernel.publish({ name }, v)));
      await restarts.tell('P', { publish: feed, values: [4, 5] });
      await ready;
      await Promise.all(sent);
      // New subscriptions, after the restart: nothing older for them.
      await restarts.tell('P', { subscribe: { [feed]: 'latest' } });
      await new Promise((r) => setTimeout(r, 300));
      await Promise.all([feed, saved].map((name) => kernel.publish({ name }, 6)));
    },
    { feed: FEED, saved: SAVED },
  );
  const ids = ['host', 'A', 'Z'];
  await expect
    .poll(() => Promise.all(ids.map((id) => records(page, `${id} ${FEED}`))))
    .toEqual(ids.map(() => [1, 2, 3, 4, 5, 6]));
  // Persistent, or in memory where the browser has no OPFS.
  await expect
    .poll(() => Promise.all(ids.map((id) => records(page, `${id} ${SAVED}`))))
    .toEqual(ids.map(() => [1, 2, 3, 6]));
  const all = await got(page);
  expect(all[`P ${FEED}`]?.at(-1)).toBe(6);
  expect(await records(page, `P ${FEED}`)).toEqual([6]);
  // The reset comes before any record from the new bus.
  for (const id of ['A', 'Z']) expect(all[`${id} ${FEED}`]?.slice(0, 2)).toEqual([1, 'reset']);
});

test('subscriptions from latest get what is published while the bus worker hangs', async ({
  page,
}) => {
  await boot(page, 2000);
  const n = await page.evaluate(async (feed) => {
    const { kernel, restarts } = window;
    restarts.got[`host ${feed}`] = [];
    kernel.subscribe({ name: feed }, (r) => restarts.got[`host ${feed}`]?.push(r.value));
    await restarts.spawn('A', { [feed]: 'latest' });
    await restarts.spawn('S');
    await kernel.publish({ name: feed }, 0);
    await new Promise((r) => setTimeout(r, 300));
    const ready = restarts.ready().then(() => true);
    await restarts.tell('S', { publish: 'stall.v1', values: [Date.now() + 60_000] });
    // It hangs now. Restarted, S doesn't send that publish again, which would
    // hang the next bus too.
    await new Promise((r) => setTimeout(r, 200));
    await kernel.restart('S');
    let value = 0;
    const sent: Promise<void>[] = [];
    let up = false;
    while (!up) {
      sent.push(kernel.publish({ name: feed }, ++value));
      // oxlint-disable-next-line no-await-in-loop -- a stream
      up = await Promise.race([ready, new Promise<false>((r) => setTimeout(() => r(false), 100))]);
      if (value > 250) throw new Error('the bus never came back');
    }
    await Promise.all(sent);
    return value;
  }, FEED);
  const want = Array.from({ length: n + 1 }, (_, i) => i);
  await expect
    .poll(() => Promise.all(['host', 'A'].map((id) => records(page, `${id} ${FEED}`))))
    .toEqual([want, want]);
});

// What the old bus had answered but not delivered went with its log; what it
// had delivered but not answered is sent again, and arrives twice.
test('a crash in the middle of a burst loses no record the bus had not answered', async ({
  page,
}) => {
  await boot(page);
  const unanswered = await page.evaluate(async (feed) => {
    const { kernel, restarts } = window;
    restarts.got[`host ${feed}`] = [];
    await restarts.spawn('A', { [feed]: 'latest' });
    const waiting = new Set<number>();
    const sent: Promise<unknown>[] = [];
    const burst = (first: number): void => {
      for (let i = first; i < first + 45; i++) {
        waiting.add(i);
        sent.push(kernel.publish({ name: feed }, i).then(() => waiting.delete(i)));
      }
    };
    let left: number[] | undefined;
    const crashed = new Promise<void>((done) => {
      kernel.subscribe({ name: feed }, (r) => {
        restarts.got[`host ${feed}`]?.push(r.value);
        if (left) return;
        // The bus may have answered the whole first half by now, never this one.
        burst(45);
        left = [...waiting];
        kernel.debug.crashBus();
        done();
      });
    });
    // Until the host's own subscription is in place, on another port.
    await new Promise((r) => setTimeout(r, 300));
    burst(0);
    await crashed;
    await Promise.all(sent);
    return left ?? [];
  }, FEED);
  expect(unanswered.length).toBeGreaterThanOrEqual(45);
  /** The records in `unanswered` one subscription didn't get. */
  const missed = async (id: string): Promise<number[]> => {
    const values = new Set(await records(page, `${id} ${FEED}`));
    return unanswered.filter((v) => !values.has(v));
  };
  await expect.poll(() => Promise.all(['host', 'A'].map(missed))).toEqual([[], []]);
});

// Firefox and WebKit hand such an isolate its new bus port before the answer
// that still waits on the old one. Four of them, since WebKit sometimes doesn't.
for (const topic of [FEED, SAVED])
  test(`an isolate busy from its subscribe until the new port is there gets what was published meanwhile: ${topic}`, async ({
    page,
  }) => {
    await boot(page);
    const memory = await page.evaluate(() => window.restarts.degraded.length > 0);
    test.skip(memory && topic === SAVED, 'no OPFS in this browser build: as the memory topic');
    const ids = ['A', 'B', 'C', 'D'];
    await page.evaluate(
      async ({ name, readers }) => {
        const { kernel, restarts } = window;
        // An earlier instance reads and commits 1; what follows subscribes again.
        await Promise.all(readers.map((id) => restarts.spawn(id, { [name]: 'latest' })));
        await kernel.publish({ name }, 1);
        await new Promise((r) => setTimeout(r, 500));
        await Promise.all(readers.map((id) => kernel.stop(id)));
        await Promise.all(readers.map((id) => restarts.spawn(id)));
        const busy = readers.map((id) =>
          restarts.tell(id, { subscribe: { [name]: 'latest' }, busyMs: 1200 }),
        );
        // The bus answers them meanwhile.
        await new Promise((r) => setTimeout(r, 200));
        const ready = restarts.ready();
        kernel.debug.crashBus();
        await kernel.publish({ name }, 2);
        await ready;
        await Promise.all(busy);
        await kernel.publish({ name }, 3);
      },
      { name: topic, readers: ids },
    );
    await expect
      .poll(() => Promise.all(ids.map((id) => records(page, `${id} ${topic}`))))
      .toEqual(ids.map(() => [1, 2, 3]));
  });

test('after a page reload and a bus restart, a new subscription starts at its from, not after an earlier commit', async ({
  page,
}) => {
  await boot(page);
  const memory = await page.evaluate(() => window.restarts.degraded.length > 0);
  test.skip(memory, 'no OPFS in this browser build: the topic is lost with the page');
  await page.evaluate(async (saved) => {
    const { kernel, restarts } = window;
    await Promise.all(['X', 'Y'].map((id) => restarts.spawn(id, { [saved]: 'earliest' })));
    await Promise.all([1, 2, 3].map((v) => kernel.publish({ name: saved }, v)));
    // Past the commit interval.
    await new Promise((r) => setTimeout(r, 500));
  }, SAVED);
  // Reloading drops the old page; its bus worker lets go of the lock a moment later.
  await expect(async () => {
    await boot(page);
    expect(await page.evaluate(() => window.restarts.degraded)).toEqual([]);
  }).toPass();
  await page.evaluate(async (saved) => {
    const { kernel, restarts } = window;
    await Promise.all(['X', 'Y'].map((id) => restarts.spawn(id)));
    await kernel.publish({ name: saved }, 4);
    const ready = restarts.ready();
    kernel.debug.crashBus();
    await ready;
    await restarts.tell('X', { subscribe: { [saved]: 'earliest' } });
    await restarts.tell('Y', { subscribe: { [saved]: 'latest' } });
    await new Promise((r) => setTimeout(r, 300));
    await kernel.publish({ name: saved }, 5);
  }, SAVED);
  await expect.poll(async () => (await got(page))[`X ${SAVED}`]).toEqual([1, 2, 3, 4, 5]);
  await expect.poll(async () => (await got(page))[`Y ${SAVED}`]).toEqual([5]);
});
