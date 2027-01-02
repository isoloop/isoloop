// Visual test isolate that tries everything that goes between an isolate and
// the host, and shows what came of it as JSON in `.out`, with an id of this
// start (`life`). A click on `.ask` makes every host call and asks the inspector
// for a snapshot; one on `.crash` throws where the runtime can't catch it. On
// shutdown it says so on notes.v1.
import { count, notes } from './contracts';

type Ctx = {
  root?: Element;
  onShutdown: (fn: () => Promise<void>) => void;
  inspector?: { snapshot(): Promise<{ isolates: unknown[] }> };
  bus: {
    publish(topic: unknown, value: unknown): Promise<void>;
    subscribe(topic: unknown, fn: (r: { value: unknown }) => void, opts: { from: string }): unknown;
  };
  host: {
    measure(node: unknown): Promise<{ width: number }>;
    focus(node: unknown): Promise<void>;
    scrollIntoView(node: unknown): Promise<void>;
    navigate(href: string): Promise<boolean>;
    requestCanvas(node: unknown): Promise<unknown>;
  };
};

export default {
  start({ root, bus, host, inspector, onShutdown }: Ctx): void {
    if (!root) throw new Error('no root');
    const add = (tag: string, cls: string): Element => {
      const el = document.createElement(tag);
      el.setAttribute('class', cls);
      root.append(el);
      return el;
    };
    const life = Math.random().toString(36).slice(2);
    const ask = add('button', 'ask');
    const crash = add('button', 'crash');
    const field = add('input', 'field');
    const canvas = add('canvas', 'canvas');
    canvas.setAttribute('style', 'width: 40px; height: 30px; display: block');
    const out = add('p', 'out');

    const shown: Record<string, unknown> = { life, clicks: 0 };
    const show = (what: string, value: unknown): void => {
      shown[what] = value;
      out.textContent = JSON.stringify(shown);
    };
    const showResult = (what: string, call: Promise<unknown>): void => {
      call.then(
        (v) => show(what, v),
        (e: unknown) => show(what, String(e)),
      );
    };

    let clicks = 0;
    ask.addEventListener('click', () => {
      show('clicks', ++clicks);
      showResult(
        'measure',
        host.measure(canvas).then((r) => r.width),
      );
      showResult(
        'focus',
        host.focus(field).then(() => 'done'),
      );
      showResult(
        'scrollIntoView',
        host.scrollIntoView(field).then(() => 'done'),
      );
      if (inspector)
        showResult(
          'inspect',
          inspector.snapshot().then((s) => s.isolates.length),
        );
      showResult('navigate', host.navigate(`/${life}`));
      showResult(
        'requestCanvas',
        host.requestCanvas(canvas).then((c) => c instanceof OffscreenCanvas),
      );
    });
    canvas.addEventListener('resize', (e) => show('resize', Reflect.get(e, 'width')));
    crash.addEventListener('click', () => {
      setTimeout(() => {
        throw new Error('crash');
      }, 0);
    });
    bus.subscribe(count, (r) => show('record', r.value), { from: 'earliest' });
    onShutdown(() => bus.publish(notes, `${life} stops`));
    show('clicks', clicks);
  },
};
