// A Module Federation container written by hand: an ES module with
// `init(shareScope)` and `get(expose)`, as a remote's ESM entry is. It brings
// no Preact of its own: it takes Preact, its hooks and its JSX runtime from
// the share scope, which calls the loader's `import()`s for them.
import type * as Preact from 'preact';
import type * as Hooks from 'preact/hooks';
import type * as JsxRuntime from 'preact/jsx-runtime';
import { CHANNEL, type Report } from './app/report';

type Shared = { get: () => Promise<() => unknown> | (() => unknown) };
type Scope = Record<string, Record<string, Shared>>;

let scope: Scope = {};

export function init(shareScope: Scope): void {
  scope = shareScope;
}

/** The module the share scope holds for `name`. */
async function shared(name: string): Promise<unknown> {
  const versions = scope[name];
  const entry = versions ? Object.values(versions)[0] : undefined;
  if (!entry) throw new Error(`no shared ${name}`);
  const factory = await entry.get();
  return factory();
}

/** `mod` as the module it was shared as, once it has `fn`. */
function as<T>(mod: unknown, fn: keyof T & string): T {
  if (typeof mod !== 'object' || mod === null || typeof Reflect.get(mod, fn) !== 'function') {
    throw new Error(`the shared module has no ${fn}()`);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above
  return mod as T;
}

/** Takes each of `names` from the share scope; Preact and its hooks come first. */
async function describe(names: string[]): Promise<string> {
  const [preact, hooks] = await Promise.all(names.map(shared));
  as<typeof Preact>(preact, 'h');
  as<typeof Hooks>(hooks, 'useState');
  return names.join(',');
}

const app = {
  default: {
    async start(ctx: { root?: Element }): Promise<void> {
      const text = await describe(['preact', 'preact/hooks', 'preact/jsx-runtime']);
      const { h, render } = as<typeof Preact>(await shared('preact'), 'render');
      const { useState } = as<typeof Hooks>(await shared('preact/hooks'), 'useState');
      const { jsx } = as<typeof JsxRuntime>(await shared('preact/jsx-runtime'), 'jsx');
      function Out() {
        const [value] = useState(text);
        return h('span', { class: 'out' }, value);
      }
      if (ctx.root) render(jsx(Out, {}), ctx.root);
      const channel = new BroadcastChannel(CHANNEL);
      const report: Report = { id: 'mf', ok: true, text, document: typeof document };
      channel.postMessage(report);
      channel.close();
    },
  },
};

export function get(expose: string): () => Promise<unknown> {
  if (expose === './App.isolate') return () => Promise.resolve(app);
  if (expose === './shared') {
    return () => Promise.resolve({ describe: () => describe(['preact', 'preact/hooks']) });
  }
  throw new Error(`fake remote: no expose ${expose}`);
}
