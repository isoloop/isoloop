import type { WElement } from './dom';
import { str } from './event-target';

/** What `element.style` offers: declarations by property name, plus the methods frameworks call. */
export type WStyle = {
  setProperty(name: string, value: string | null): void;
  removeProperty(name: string): string;
  getPropertyValue(name: string): string;
  cssText: string;
  [property: string]: unknown;
};

/** `element.style`: property writes and setProperty, kept as the `style` attribute. */
const kebab = (name: string): string =>
  name.startsWith('--') ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function createStyle(el: WElement): WStyle {
  const decls = new Map<string, string>();
  const write = () => {
    const text = [...decls].map(([k, v]) => `${k}: ${v};`).join(' ');
    if (text) el.setAttribute('style', text);
    else el.removeAttribute('style');
  };
  const set = (name: string, value: unknown) => {
    const v = str(value);
    if (v === '') decls.delete(name);
    else decls.set(name, v);
  };
  const api = {
    setProperty(name: string, value: string | null) {
      set(kebab(name), value);
      write();
    },
    removeProperty(name: string) {
      const old = decls.get(kebab(name)) ?? '';
      decls.delete(kebab(name));
      write();
      return old;
    },
    getPropertyValue(name: string) {
      return decls.get(kebab(name)) ?? '';
    },
    get cssText() {
      return [...decls].map(([k, v]) => `${k}: ${v};`).join(' ');
    },
    set cssText(text: string) {
      decls.clear();
      for (const part of text.split(';')) {
        const i = part.indexOf(':');
        if (i > 0) set(part.slice(0, i).trim(), part.slice(i + 1).trim());
      }
      write();
    },
  };
  return new Proxy(api, {
    get(t, key, receiver) {
      if (typeof key !== 'string' || key in t) return Reflect.get(t, key, receiver) as unknown;
      return decls.get(kebab(key === 'cssFloat' ? 'float' : key)) ?? '';
    },
    set(t, key, value, receiver) {
      if (typeof key !== 'string' || key in t) return Reflect.set(t, key, value, receiver);
      set(kebab(key === 'cssFloat' ? 'float' : key), value);
      write();
      return true;
    },
  });
}

/**
 * `element.classList`: a view of the `class`
 * attribute, so every write travels as an `attr` record.
 */
export class WDOMTokenList {
  /** @internal */ readonly isoEl: WElement;

  constructor(el: WElement) {
    this.isoEl = el;
  }

  /** @internal */ isoTokens(): string[] {
    const tokens: string[] = [];
    for (const t of (this.isoEl.getAttribute('class') ?? '').split(/[\t\n\f\r ]+/)) {
      if (t !== '' && !tokens.includes(t)) tokens.push(t);
    }
    return tokens;
  }

  /** @internal */ isoWrite(tokens: string[]): void {
    this.isoEl.setAttribute('class', tokens.join(' '));
  }

  get length(): number {
    return this.isoTokens().length;
  }
  get value(): string {
    return this.isoEl.getAttribute('class') ?? '';
  }
  set value(v: string) {
    this.isoEl.setAttribute('class', v);
  }
  item(i: number): string | null {
    return this.isoTokens()[i] ?? null;
  }
  contains(token: string): boolean {
    return this.isoTokens().includes(token);
  }
  add(...tokens: string[]): void {
    const list = this.isoTokens();
    for (const t of tokens) if (!list.includes(t)) list.push(t);
    this.isoWrite(list);
  }
  remove(...tokens: string[]): void {
    this.isoWrite(this.isoTokens().filter((t) => !tokens.includes(t)));
  }
  toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const on = force ?? !has;
    if (on && !has) this.add(token);
    else if (!on && has) this.remove(token);
    return on;
  }
  replace(token: string, next: string): boolean {
    const list = this.isoTokens();
    const i = list.indexOf(token);
    if (i < 0) return false;
    list[i] = next;
    this.isoWrite(list.filter((t, j) => list.indexOf(t) === j));
    return true;
  }
  toString(): string {
    return this.value;
  }
  [Symbol.iterator](): IterableIterator<string> {
    return this.isoTokens()[Symbol.iterator]();
  }
}

const dataAttr = (key: string): string =>
  `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const dataKey = (attr: string): string =>
  attr.slice(5).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

/**
 * `element.dataset`: camelCase keys over the
 * `data-*` attributes, so every write travels as an `attr` record.
 */
export function createDataset(el: WElement): Record<string, string | undefined> {
  return new Proxy(
    {},
    {
      get: (_t, key) =>
        typeof key === 'string' ? (el.getAttribute(dataAttr(key)) ?? undefined) : undefined,
      set(_t, key, value) {
        if (typeof key !== 'string') return false;
        el.setAttribute(dataAttr(key), value);
        return true;
      },
      deleteProperty(_t, key) {
        if (typeof key === 'string') el.removeAttribute(dataAttr(key));
        return true;
      },
      has: (_t, key) => typeof key === 'string' && el.hasAttribute(dataAttr(key)),
      ownKeys: () => [...el.isoAttrs.keys()].filter((n) => n.startsWith('data-')).map(dataKey),
      getOwnPropertyDescriptor(_t, key) {
        if (typeof key !== 'string' || !el.hasAttribute(dataAttr(key))) return undefined;
        return {
          value: el.getAttribute(dataAttr(key)),
          writable: true,
          enumerable: true,
          configurable: true,
        };
      },
    },
  );
}
