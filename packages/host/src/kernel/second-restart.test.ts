// An isolate's second restart: everything that goes between it and the host
// reaches the worker it runs in now, and comes from that one. A part of the
// kernel that kept hold of an earlier worker could get through one restart
// unnoticed.
import { afterEach, expect, it, vi } from 'vitest';
import list, { count, notes } from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  document.body.replaceChildren();
});

const WAIT = { timeout: 8000 };

function setup() {
  const asked: string[] = [];
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
    // Accepted without a change of the page's URL.
    onNavigate: ({ href }) => {
      asked.push(new URL(href).pathname);
      return true;
    },
  });
  kernels.push(kernel);
  const surface = document.createElement('div');
  document.body.append(surface);
  kernel.spawn({
    id: 'A',
    src: url('../__fixtures__/sleep-restarted.ts'),
    surface,
    grants: { publish: ['*'], subscribe: ['*'], navigate: true },
  });

  const shadow = () => surface.querySelector('iso-surface')?.shadowRoot;
  const click = (cls: string) => shadow()?.querySelector<HTMLElement>(`.${cls}`)?.click();
  /** What the isolate shows (the fixture's `.out`). */
  const shown = (): Record<string, unknown> => {
    const text = shadow()?.querySelector('.out')?.textContent;
    const v: unknown = text ? JSON.parse(text) : {};
    return { ...(typeof v === 'object' ? v : {}) };
  };
  const lives: string[] = [];
  /** Waits until a worker that hasn't been seen before shows itself. */
  const newLife = async (): Promise<string> => {
    const life = await vi.waitFor(() => {
      const { life: now } = shown();
      if (typeof now !== 'string' || lives.includes(now)) throw new Error('no new worker yet');
      return now;
    }, WAIT);
    lives.push(life);
    return life;
  };
  return { kernel, asked, shadow, click, shown, newLife };
}

it.each([
  ['kernel.restart()', (o: ReturnType<typeof setup>): void => void o.kernel.restart('A')],
  ['a crash', (o: ReturnType<typeof setup>): void => o.click('crash')],
] as const)(
  'after a second restart by %s, every host call and message reaches the live worker',
  async (_name, restart) => {
    const o = setup();
    const { kernel, asked, shadow, click, shown, newLife } = o;
    await newLife();
    restart(o);
    await newLife();
    restart(o);
    const life = await newLife();

    // A record, then a DOM event, whose handler makes every host call.
    await kernel.publish(count, 1);
    click('ask');
    await vi.waitFor(
      () =>
        expect(shown()).toEqual({
          life,
          clicks: 1,
          record: 1,
          measure: 40,
          focus: 'done',
          scrollIntoView: 'done',
          navigate: true,
          requestCanvas: true,
          resize: 40,
        }),
      WAIT,
    );
    expect(shadow()?.activeElement?.className).toBe('field');
    expect(asked).toEqual([`/${life}`]);

    // The connection to a new bus.
    kernel.debug.crashBus();
    await kernel.publish(count, 2);
    await vi.waitFor(() => expect(shown()).toMatchObject({ life, record: 2 }), WAIT);

    // The request to shut down.
    const said: string[] = [];
    kernel.subscribe(notes, (r) => void said.push(r.value), { from: 'earliest' });
    await kernel.stop('A');
    await vi.waitFor(() => expect(said).toEqual([`${life} stops`]), WAIT);
    expect(kernel.debug.workers().live).toBe(0);
  },
);
