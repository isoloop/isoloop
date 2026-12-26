import type { WElement } from './dom';
import { type ListenerFn, type WEventTarget, domError } from './event-target';

/**
 * Event handler properties (`onclick`…), as in the DOM's GlobalEventHandlers.
 * Frameworks check `'oninput' in document` and `'onclick' in el` to learn
 * event names (React's input events, Preact 10's lowercasing); setting one
 * adds the handler as a listener, as in the DOM.
 */
const HANDLER_EVENTS = [
  'abort',
  'animationend',
  'animationiteration',
  'animationstart',
  'auxclick',
  'beforeinput',
  'blur',
  'cancel',
  'change',
  'click',
  'close',
  'contextmenu',
  'copy',
  'cut',
  'dblclick',
  'drag',
  'dragend',
  'dragenter',
  'dragleave',
  'dragover',
  'dragstart',
  'drop',
  'error',
  'focus',
  'input',
  'invalid',
  'keydown',
  'keypress',
  'keyup',
  'load',
  'mousedown',
  'mouseenter',
  'mouseleave',
  'mousemove',
  'mouseout',
  'mouseover',
  'mouseup',
  'paste',
  'pointercancel',
  'pointerdown',
  'pointerenter',
  'pointerleave',
  'pointermove',
  'pointerout',
  'pointerover',
  'pointerup',
  'reset',
  'resize',
  'scroll',
  'select',
  'submit',
  'toggle',
  'touchcancel',
  'touchend',
  'touchmove',
  'touchstart',
  'transitionend',
  'wheel',
];

export function defineHandlers(proto: WEventTarget): void {
  const handlers = new WeakMap<WEventTarget, Map<string, ListenerFn>>();
  for (const type of HANDLER_EVENTS) {
    Object.defineProperty(proto, `on${type}`, {
      configurable: true,
      enumerable: true,
      get(this: WEventTarget): ListenerFn | null {
        return handlers.get(this)?.get(type) ?? null;
      },
      set(this: WEventTarget, fn: unknown) {
        const own = handlers.get(this) ?? new Map<string, ListenerFn>();
        handlers.set(this, own);
        const old = own.get(type);
        if (old) this.removeEventListener(type, old);
        if (typeof fn === 'function') {
          const handler: ListenerFn = (e) => {
            Reflect.apply(fn, this, [e]);
          };
          own.set(type, handler);
          this.addEventListener(type, handler);
        } else own.delete(type);
      },
    });
  }
}

/** What a layout read should use instead: the host measures the real element. */
const MEASURE =
  'ask the host with `ctx.host.measure(node)` (`useHost().measure` in React and Preact)';
const ANIMATE = 'animate with CSS transitions or animations, set through classes or `style`';

/**
 * Layout members a worker can't have, by name, with what to use instead.
 * They exist so a read or a call fails with `NotSupportedError` and a hint,
 * never with a fake value or a bare `undefined`. `scrollTop` and `scrollLeft` aren't here: they read the offsets
 * of the last `scroll` event.
 */
export const LAYOUT_METHODS: Readonly<Record<string, string>> = {
  getBoundingClientRect: MEASURE,
  getClientRects: MEASURE,
  animate: ANIMATE,
  getAnimations: ANIMATE,
};

/** Read-only layout properties, as for {@link LAYOUT_METHODS}. */
export const LAYOUT_PROPERTIES: Readonly<Record<string, string>> = {
  offsetWidth: MEASURE,
  offsetHeight: MEASURE,
  offsetTop: MEASURE,
  offsetLeft: MEASURE,
  offsetParent: MEASURE,
  clientWidth: MEASURE,
  clientHeight: MEASURE,
  clientTop: MEASURE,
  clientLeft: MEASURE,
  scrollWidth: MEASURE,
  scrollHeight: MEASURE,
};

/** The error a layout member throws: `NotSupportedError`, naming what to use instead. */
export const layoutError = (name: string, instead: string): Error =>
  domError('NotSupportedError', `${name} needs layout, which an isolate doesn't have; ${instead}`);

export function defineLayoutStubs(proto: WElement): void {
  for (const [name, instead] of Object.entries(LAYOUT_METHODS)) {
    Object.defineProperty(proto, name, {
      configurable: true,
      writable: true,
      value(): never {
        throw layoutError(`${name}()`, instead);
      },
    });
  }
  for (const [name, instead] of Object.entries(LAYOUT_PROPERTIES)) {
    Object.defineProperty(proto, name, {
      configurable: true,
      get(): never {
        throw layoutError(name, instead);
      },
    });
  }
}
