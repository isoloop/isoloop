// Isolates that restart twice, with a bus restart in each of their three lives:
// host calls, events, records and the inspector's port reach the worker they run
// in now, and what comes back is from that one. All are used in every life, so a
// part of the kernel that kept hold of the first worker it used is found too.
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

/** The page's side of one visual isolate. */
function visual(kernel: Kernel, id: string) {
  const surface = document.createElement('div');
  document.body.append(surface);
  kernel.spawn({
    id,
    src: url('../__fixtures__/sleep-restarted.ts'),
    surface,
    grants: { publish: ['*'], subscribe: ['*'], navigate: true, inspect: true },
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
  return { id, shadow, click, shown, newLife };
}
type Visual = ReturnType<typeof visual>;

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
  const visuals = ['A', 'B'].map((id) => visual(kernel, id));
  // Says `H <value>` on notes.v1 for each record.
  kernel.spawn({
    id: 'H',
    src: url('../__fixtures__/slow-to-stop.ts'),
    grants: { publish: ['*'], subscribe: ['*'] },
    config: { stopMs: 0 },
  });
  const said: string[] = [];
  kernel.subscribe(notes, (r) => void said.push(r.value), { from: 'earliest' });
  return { kernel, asked, visuals, said };
}

/** A DOM event, whose handler makes every host call and asks the inspector, and what comes back. */
async function callsReach(o: Visual, life: string, record: number, asked: string[]) {
  asked.length = 0;
  o.click('ask');
  await vi.waitFor(
    () =>
      expect(o.shown()).toEqual({
        life,
        clicks: 1,
        record,
        measure: 40,
        focus: 'done',
        scrollIntoView: 'done',
        navigate: true,
        requestCanvas: true,
        inspect: 3,
        resize: 40,
      }),
    WAIT,
  );
  expect(o.shadow()?.activeElement?.className).toBe('field');
  expect(asked).toEqual([`/${life}`]);
}

it.each([
  ['kernel.restart()', (k: Kernel, o: Visual): void => void k.restart(o.id)],
  ['a crash', (_k: Kernel, o: Visual): void => o.click('crash')],
] as const)(
  'through two restarts by %s, host calls, events, records and the inspector reach the live worker',
  async (_name, restart) => {
    const { kernel, asked, visuals, said } = setup();
    let record = 0;
    /** A record, which every isolate gets on the connection it has now. */
    const recordReaches = async (lives: string[]) => {
      await kernel.publish(count, ++record);
      await vi.waitFor(() => {
        for (const [i, o] of visuals.entries())
          expect(o.shown()).toMatchObject({ life: lives[i], record });
        expect(said).toContain(`H ${record}`);
      }, WAIT);
    };
    let lives: string[] = [];
    /* oxlint-disable no-await-in-loop -- one life, and one isolate, after the other */
    for (let life = 1; life <= 3; life++) {
      if (life > 1) {
        for (const o of visuals) restart(kernel, o);
        void kernel.restart('H');
      }
      lives = await Promise.all(visuals.map((o) => o.newLife()));
      await recordReaches(lives);
      for (const [i, o] of visuals.entries()) await callsReach(o, lives[i] ?? '', record, asked);
      // The connection to a new bus.
      kernel.debug.crashBus();
      await recordReaches(lives);
    }
    // The request to shut down.
    for (const [i, o] of visuals.entries()) {
      await kernel.stop(o.id);
      await vi.waitFor(() => expect(said).toContain(`${lives[i]} stops`), WAIT);
    }
    /* oxlint-enable no-await-in-loop */
    await kernel.stop('H');
    expect(kernel.debug.workers().live).toBe(0);
  },
);
