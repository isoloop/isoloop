// How the fixture isolates report: on a BroadcastChannel the test page
// listens to, since a headless isolate has no surface to show a result on.
export const CHANNEL = 'isoloop-vite-preload';

export type Report = { id: string; ok: boolean; text: string; document: string };

/**
 * What the same-server page (same-server.ts) posts to the suite: the report,
 * with the colour of the `.out` element the isolate rendered, or `null`.
 */
export type SameServerResult = Report & { color: string | null };

export async function report(id: string, run: () => Promise<string>): Promise<void> {
  const channel = new BroadcastChannel(CHANNEL);
  const document = typeof globalThis.document;
  try {
    channel.postMessage({ id, ok: true, text: await run(), document } satisfies Report);
  } catch (err) {
    const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    channel.postMessage({ id, ok: false, text, document } satisfies Report);
  } finally {
    channel.close();
  }
}

/** Shows `text` in the isolate's surface, when it has one. */
export function show(root: Element | undefined, text: string, cls = ''): void {
  if (!root) return;
  const out = document.createElement('span');
  out.setAttribute('class', `out ${cls}`.trim());
  out.textContent = text;
  root.append(out);
}
