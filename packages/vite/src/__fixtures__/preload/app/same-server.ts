// A page that spawns isolates from the dev server that serves the page
// itself, with the workers from `virtual:isoloop/workers`, as an app's page
// does under `vite dev`. The browser suite opens it in an iframe and names
// the isolate in the query (`?iso=static-css&surface`). The page posts the
// isolate's report to its parent, with the colour of the `.out` element the
// isolate rendered, or `null` without a surface.
import { createKernel } from '@isoloop/host';
import workers from 'virtual:isoloop/workers';
import { CHANNEL, type Report, type SameServerResult } from './report';

const query = new URLSearchParams(location.search);
const id = query.get('iso') ?? '';

/**
 * The colour of the `.out` element the isolate rendered into `root`, which
 * the surface shows a little after the isolate reports; `null` if it never
 * shows within 5 s.
 */
function colorOf(root: Element, tries = 100): Promise<string | null> {
  const out = root.querySelector('iso-surface')?.shadowRoot?.querySelector('.out');
  if (out) return Promise.resolve(getComputedStyle(out).color);
  if (tries === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    setTimeout(() => resolve(colorOf(root, tries - 1)), 50);
  });
}

async function run(): Promise<SameServerResult> {
  const root = query.has('surface')
    ? document.body.appendChild(document.createElement('section'))
    : undefined;
  // No contracts, so no bus worker.
  const kernel = createKernel({
    workers: { isolateBootstrap: workers.isolateBootstrap },
    supervisor: { strategy: 'never' },
  });
  const channel = new BroadcastChannel(CHANNEL);
  try {
    const report = await new Promise<Report>((resolve) => {
      const timer = setTimeout(() => {
        resolve({ id, ok: false, text: 'no report within 10 s', document: '?' });
      }, 10_000);
      channel.addEventListener('message', (e: MessageEvent<Report>) => {
        if (e.data.id !== id) return;
        clearTimeout(timer);
        resolve(e.data);
      });
      kernel.on('isolate:crash', (e) => {
        clearTimeout(timer);
        resolve({ id, ok: false, text: `crash: ${e.message}`, document: '?' });
      });
      kernel.spawn({
        id,
        src: new URL(`iso/${id}.ts`, location.href).href,
        ...(root ? { surface: root } : {}),
      });
    });
    const color = report.ok && root ? await colorOf(root) : null;
    return { ...report, color };
  } finally {
    channel.close();
    await kernel.destroy();
  }
}

run().then(
  (result) => {
    parent.postMessage(result, '*');
  },
  (err: unknown) => {
    const text = `page: ${err instanceof Error ? err.message : String(err)}`;
    parent.postMessage({ id, ok: false, text, document: '?', color: null }, '*');
  },
);
