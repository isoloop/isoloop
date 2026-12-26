import type { Namespace, NodeId } from '../shared/records';
import {
  type Core,
  HTML_NS,
  SVG_NS,
  WComment,
  WDocumentFragment,
  type WElement,
  WText,
} from './dom';
import {
  WHTMLElement,
  WHTMLIFrameElement,
  WHTMLInputElement,
  WHTMLOptionElement,
  WHTMLSelectElement,
  WHTMLTextAreaElement,
  WSVGElement,
} from './elements';
import { WEventTarget, domError } from './event-target';
import { defineHandlers } from './handlers';

const HTML_CLASSES: Record<
  string,
  new (doc: WDocument, id: NodeId, tag: string, ns: Namespace) => WElement
> = {
  input: WHTMLInputElement,
  textarea: WHTMLTextAreaElement,
  select: WHTMLSelectElement,
  option: WHTMLOptionElement,
  iframe: WHTMLIFrameElement,
};

/** @internal */
export class WDocument extends WEventTarget {
  readonly nodeType = 9;
  readonly nodeName = '#document';
  /** @internal */ readonly isoCore: Core;
  /** Set by `install()`: the worker global. */
  defaultView: unknown = null;
  readonly activeElement = null;
  /** `null`, as for every document. */
  readonly ownerDocument = null;
  /** A detached body, for code that falls back to `document.body`. */
  readonly body: WHTMLElement;
  /**
   * A detached head: React 19 hoists `<title>`, `<meta>` and `<link>` into
   * it. The bridge doesn't render it.
   */
  readonly head: WHTMLElement;

  constructor(core: Core) {
    super();
    this.isoCore = core;
    this.body = new WHTMLElement(this, -1, 'body', 'html');
    this.head = new WHTMLElement(this, -2, 'head', 'html');
  }

  createElement(tag: string): WElement {
    const t = tag.toLowerCase();
    const C = Object.hasOwn(HTML_CLASSES, t) ? HTML_CLASSES[t] : undefined;
    return new (C ?? WHTMLElement)(this, this.isoCore.nextId++, t, 'html');
  }

  createElementNS(ns: string | null, tag: string): WElement {
    if (ns === SVG_NS) return new WSVGElement(this, this.isoCore.nextId++, tag, 'svg');
    if (ns === HTML_NS || ns === null) return this.createElement(tag);
    throw domError('NotSupportedError', `createElementNS: namespace ${ns} isn't supported`);
  }

  /** `data` is converted with `String()`, as in the DOM: Preact passes numbers. */
  createTextNode(data: unknown): WText {
    return new WText(this, this.isoCore.nextId++, String(data));
  }

  createComment(data: unknown): WComment {
    return new WComment(this, this.isoCore.nextId++, String(data));
  }

  /** Fragments never reach the host, so they take no id from the shared counter. */
  createDocumentFragment(): WDocumentFragment {
    return new WDocumentFragment(this, -3);
  }

  /**
   * The first element in tree order with this `id`:
   * under the render root, then the detached head. Nodes not yet inserted
   * aren't in the document, so they aren't found.
   */
  getElementById(id: string): WElement | null {
    const walk = (el: WElement): WElement | null => {
      for (const c of el.children) {
        if (c.getAttribute('id') === id) return c;
        const deeper = walk(c);
        if (deeper) return deeper;
      }
      return null;
    };
    for (const root of this.isoCore.roots) {
      const hit = walk(root);
      if (hit) return hit;
    }
    return walk(this.head);
  }

  /**
   * Type selectors only, alone or as a `head > title` child chain: what React
   * 19 asks when it hoists a `<title>`. Anything else throws.
   */
  querySelector(selector: string): WElement | null {
    const steps = selector.split('>').map((t) => t.trim().toLowerCase());
    if (!steps.every((t) => /^[a-z][a-z0-9-]*$/.test(t))) {
      throw domError('NotSupportedError', `querySelector: "${selector}" isn't supported yet`);
    }
    const matches = (el: WElement): boolean => {
      let n: WElement | null = el;
      for (let i = steps.length - 1; i >= 0; i--) {
        if (!n || n.localName !== steps[i]) return false;
        n = i > 0 ? n.parentElement : null;
      }
      return true;
    };
    const walk = (el: WElement): WElement | null => {
      for (const c of el.children) {
        if (matches(c)) return c;
        const deeper = walk(c);
        if (deeper) return deeper;
      }
      return null;
    };
    for (const top of [this.head, this.body]) {
      if (matches(top)) return top;
      const hit = walk(top);
      if (hit) return hit;
    }
    return null;
  }
}

defineHandlers(WDocument.prototype);
