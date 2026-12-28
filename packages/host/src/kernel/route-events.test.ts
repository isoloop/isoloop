// The route topic with the kernel and a real bus (ADR 0002): what a new bus
// is given, and what happens to a `history.state` too large for a record.
import { routeTopic, type RouteValue } from '@isoloop/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import list, { count } from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const page = { href: location.href, state: history.state as unknown };
const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  history.replaceState(page.state, '', page.href);
});

const WAIT = { timeout: 8000 };

function setup() {
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/contracts.ts'), list },
    workers: { isolateBootstrap: 'unused.js', bus: worker('../../../bus/src/worker.ts') },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  const routes: RouteValue[] = [];
  kernel.subscribe(routeTopic, (r) => routes.push(r.value), { from: 'earliest' });
  return { kernel, routes };
}

it('each new bus gets the current route, though the URL is the same', async () => {
  const { kernel, routes } = setup();
  for (let n = 1; n <= 2; n++) {
    history.replaceState({ n }, '', `/orders/${n}?tab=open#top`);
    kernel.syncRoute();
    const current = {
      href: location.href,
      pathname: `/orders/${n}`,
      path: `/orders/${n}`,
      search: '?tab=open',
      hash: '#top',
      state: { n },
    };
    // oxlint-disable-next-line no-await-in-loop -- one restart after the other
    await vi.waitFor(() => expect(routes.at(-1)).toEqual(current), WAIT);
    // Answered after the route's publish, so that one isn't sent again by itself.
    // oxlint-disable-next-line no-await-in-loop -- as above
    await kernel.publish(count, n);
    routes.length = 0;
    kernel.debug.crashBus();
    // oxlint-disable-next-line no-await-in-loop -- as above
    await vi.waitFor(() => expect(routes.at(-1)).toEqual(current), WAIT);
  }
});

it('a state too large for a record is dropped: an event with its size, and the route without it', async () => {
  history.replaceState(null, '', '/before');
  const { kernel, routes } = setup();
  await vi.waitFor(() => expect(routes).toHaveLength(1), WAIT);
  const dropped: { bytes: number }[] = [];
  kernel.on('route:state_dropped', (e) => dropped.push(e));
  // A record takes 256 KiB; the size counts two bytes a character.
  for (const length of [200_000, 300_000]) {
    const state = { blob: 'x'.repeat(length) };
    routes.length = 0;
    dropped.length = 0;
    history.replaceState(state, '', `/after/${length}`);
    kernel.syncRoute();
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await vi.waitFor(() => expect(routes).toHaveLength(1), WAIT);
    expect(dropped).toEqual([{ bytes: JSON.stringify(state).length * 2 }]);
    expect(routes[0]).toMatchObject({ pathname: `/after/${length}`, state: null });
  }
});
