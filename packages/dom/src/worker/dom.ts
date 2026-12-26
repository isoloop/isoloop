/*
 * The worker-side DOM subset (ADR 0010 point 2): exactly what Preact and
 * React call, recorded as isoloop-dom@1 records while it changes. A node is
 * "known" once the host has been told about it (it's in the tree under the
 * root); only changes to known nodes become records, and a subtree that joins
 * the tree is sent whole in one `insert`. Moves inside the tree are one
 * `move` record, so the host keeps node identity.
 *
 * This file holds the nodes. Nothing here touches a global: `createDom()`
 * (recorder.ts) builds a self-contained document, and `install()` (install.ts)
 * exposes it as the worker's `document`.
 */
import {
  ROOT_ID,
  type DomRecord,
  type Namespace,
  type NodeId,
  type SerializedNode,
  type SyncedProp,
} from '../shared/records';
import type { WDocument } from './document';
import { WEventTarget, domError, str } from './event-target';
import { defineHandlers, defineLayoutStubs } from './handlers';
import { WDOMTokenList, type WStyle, createDataset, createStyle } from './style';

export const HTML_NS = 'http://www.w3.org/1999/xhtml';
export const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * One render root and where its records go. A worker has one; a pool has one
 * per visual member, all in the same document.
 */
export type Owner = {
  readonly root: WElement;
  push(r: DomRecord): void;
};

/** Shared state of one document: ids, the render roots, known nodes. */
export type Core = {
  /** The render roots, in the order they were made. */
  roots: Set<WElement>;
  nextId: number;
  known: Map<NodeId, WNode>;
  /** An element was inserted into `document.head`, which the bridge doesn't render. */
  onHead(tag: string): void;
};

/** Records a change to a known node, to the root that holds it. */
export const emit = (n: WNode, r: DomRecord): void => {
  n.isoOwner?.push(r);
};

/** @internal */
export abstract class WNode extends WEventTarget {
  static readonly ELEMENT_NODE = 1;
  static readonly TEXT_NODE = 3;
  static readonly COMMENT_NODE = 8;
  static readonly DOCUMENT_NODE = 9;
  static readonly DOCUMENT_FRAGMENT_NODE = 11;
  readonly ELEMENT_NODE = 1;
  readonly TEXT_NODE = 3;
  readonly COMMENT_NODE = 8;
  readonly DOCUMENT_FRAGMENT_NODE = 11;

  abstract readonly nodeType: number;
  abstract readonly nodeName: string;
  readonly ownerDocument: WDocument;
  /** @internal */ readonly isoId: NodeId;
  /** @internal */ isoParent: WParentNode | null = null;
  /** @internal */ isoPrev: WNode | null = null;
  /** @internal */ isoNext: WNode | null = null;
  /** @internal Whether the host knows this node (it's in the tree under the root). */
  isoKnown = false;
  /**
   * @internal The root this node was rendered under, once it has been. Kept
   * after the node leaves the tree, so it can't move to another member's root
   * in a pool.
   */
  isoOwner: Owner | null = null;

  constructor(doc: WDocument, id: NodeId) {
    super();
    this.ownerDocument = doc;
    this.isoId = id;
  }

  /** @internal */ override isoParentTarget(): WEventTarget | null {
    return this.isoParent;
  }

  /**
   * @internal The id the host knows this node by: a render root is always
   * `ROOT_ID` to its own surface, whatever its id in the document.
   */
  get isoWire(): NodeId {
    const root: WNode | undefined = this.isoOwner?.root;
    return root === this ? ROOT_ID : this.isoId;
  }

  /** @internal */ override isoListenChanged(type: string, on: boolean): void {
    if (this.isoKnown) emit(this, ['listen', this.isoWire, type, on]);
  }

  get parentNode(): WParentNode | null {
    return this.isoParent;
  }
  get parentElement(): WElement | null {
    return this.isoParent instanceof WElement ? this.isoParent : null;
  }
  get nextSibling(): WNode | null {
    return this.isoNext;
  }
  get previousSibling(): WNode | null {
    return this.isoPrev;
  }
  get firstChild(): WNode | null {
    return null;
  }
  get lastChild(): WNode | null {
    return null;
  }
  get childNodes(): readonly WNode[] {
    return [];
  }
  get isConnected(): boolean {
    return this.isoKnown;
  }
  abstract get textContent(): string;
  abstract set textContent(v: string | null);
  abstract get nodeValue(): string | null;
  abstract set nodeValue(v: string | null);

  hasChildNodes(): boolean {
    return this.firstChild !== null;
  }

  contains(other: WNode | null): boolean {
    for (let n: WNode | null = other; n; n = n.isoParent) if (n === this) return true;
    return false;
  }

  remove(): void {
    this.isoParent?.removeChild(this);
  }
}

/** What text and comment nodes share: `data`, changed with a `text` record. */
export abstract class WCharacterData extends WNode {
  /** @internal */ isoData: string;

  constructor(doc: WDocument, id: NodeId, data: string) {
    super(doc, id);
    this.isoData = data;
  }

  get data(): string {
    return this.isoData;
  }
  set data(v: unknown) {
    const data = str(v);
    if (data === this.isoData) return;
    this.isoData = data;
    if (this.isoKnown) emit(this, ['text', this.isoWire, data]);
  }
  get length(): number {
    return this.isoData.length;
  }
  get textContent(): string {
    return this.isoData;
  }
  set textContent(v: string | null) {
    this.data = v ?? '';
  }
  get nodeValue(): string | null {
    return this.isoData;
  }
  set nodeValue(v: string | null) {
    this.data = v ?? '';
  }
}

/** @internal */
export class WText extends WCharacterData {
  readonly nodeType = 3;
  readonly nodeName = '#text';
}

/**
 * A comment node: rendered on the host, inert there.
 *
 * @internal
 */
export class WComment extends WCharacterData {
  readonly nodeType = 8;
  readonly nodeName = '#comment';
}

/**
 * What elements and fragments share: an ordered child list. Changes under a
 * known parent become records; a fragment is never known.
 */
export abstract class WParentNode extends WNode {
  /** @internal */ isoFirst: WNode | null = null;
  /** @internal */ isoLast: WNode | null = null;
  /** @internal */ isoChildCache: WNode[] | null = null;

  override get firstChild(): WNode | null {
    return this.isoFirst;
  }
  override get lastChild(): WNode | null {
    return this.isoLast;
  }
  override get childNodes(): readonly WNode[] {
    if (!this.isoChildCache) {
      const list: WNode[] = [];
      for (let n = this.isoFirst; n; n = n.isoNext) list.push(n);
      this.isoChildCache = list;
    }
    return this.isoChildCache;
  }
  get children(): readonly WElement[] {
    return this.childNodes.filter((n): n is WElement => n instanceof WElement);
  }
  get firstElementChild(): WElement | null {
    return this.children[0] ?? null;
  }

  /** Text of the subtree; comments don't count, as in the DOM. */
  get textContent(): string {
    let out = '';
    for (let n = this.isoFirst; n; n = n.isoNext)
      if (!(n instanceof WComment)) out += n.textContent;
    return out;
  }
  set textContent(v: string | null) {
    this.replaceChildren(...(v ? [this.ownerDocument.createTextNode(v)] : []));
  }

  appendChild<T extends WNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  insertBefore<T extends WNode>(child: T, ref: WNode | null): T {
    if (!(child instanceof WNode)) throw new TypeError('insertBefore: not a node');
    if (ref && ref.isoParent !== this) {
      throw domError('NotFoundError', 'insertBefore: the reference node is not a child');
    }
    if (child.contains(this)) {
      throw domError('HierarchyRequestError', 'insertBefore: would create a cycle');
    }
    if (ref === child) ref = child.isoNext;
    // A fragment's children move in, in order, and leave it empty (DOM group 1).
    if (child instanceof WDocumentFragment) {
      // `childNodes` is a snapshot: moving a child builds a new one.
      for (const c of child.childNodes) this.insertBefore(c, ref);
      return child;
    }
    if (this.ownerDocument.head === (this as WParentNode) && child instanceof WElement) {
      this.ownerDocument.isoCore.onHead(child.localName);
    }
    // A node rendered under one member's root can't move under another's
    // (ADR 0015, decision 3). Thrown here, in the code doing the move.
    if (this.isoKnown && ownedElsewhere(child, this.isoOwner)) {
      throw domError(
        'HierarchyRequestError',
        "insertBefore: a node can't move to another member's root in a pool",
      );
    }
    const wasKnown = child.isoKnown;
    child.isoParent?.isoUnlink(child);
    this.isoLink(child, ref);
    const core = this.ownerDocument.isoCore;
    if (wasKnown && this.isoKnown)
      emit(this, ['move', this.isoWire, child.isoId, ref?.isoId ?? null]);
    else if (wasKnown) {
      emit(child, ['remove', child.isoId]);
      forget(child, core);
    } else if (this.isoKnown) {
      emit(this, ['insert', this.isoWire, serialize(child), ref?.isoId ?? null]);
      learn(child, core, this.isoOwner);
    }
    return child;
  }

  removeChild<T extends WNode>(child: T): T {
    if (child.isoParent !== this) throw domError('NotFoundError', 'removeChild: not a child');
    this.isoUnlink(child);
    if (child.isoKnown) {
      emit(child, ['remove', child.isoId]);
      forget(child, this.ownerDocument.isoCore);
    }
    return child;
  }

  replaceChildren(...nodes: (WNode | string)[]): void {
    while (this.isoLast) this.removeChild(this.isoLast);
    this.append(...nodes);
  }

  append(...nodes: (WNode | string)[]): void {
    for (const n of nodes) {
      this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n);
    }
  }

  /** @internal */ isoUnlink(child: WNode): void {
    if (child.isoPrev) child.isoPrev.isoNext = child.isoNext;
    else this.isoFirst = child.isoNext;
    if (child.isoNext) child.isoNext.isoPrev = child.isoPrev;
    else this.isoLast = child.isoPrev;
    child.isoParent = null;
    child.isoPrev = null;
    child.isoNext = null;
    this.isoChildCache = null;
  }

  /** @internal */ isoLink(child: WNode, ref: WNode | null): void {
    child.isoParent = this;
    child.isoNext = ref;
    child.isoPrev = ref ? ref.isoPrev : this.isoLast;
    if (child.isoPrev) child.isoPrev.isoNext = child;
    else this.isoFirst = child;
    if (ref) ref.isoPrev = child;
    else this.isoLast = child;
    this.isoChildCache = null;
  }
}

/**
 * `DocumentFragment`: a detached holder. Inserting
 * it inserts its children, in order, and empties it; it never reaches the
 * host itself.
 *
 * @internal
 */
export class WDocumentFragment extends WParentNode {
  readonly nodeType = 11;
  readonly nodeName = '#document-fragment';
  get nodeValue(): string | null {
    return null;
  }
  set nodeValue(_v: string | null) {}
}

/** @internal */
export class WElement extends WParentNode {
  readonly nodeType = 1;
  readonly localName: string;
  readonly namespaceURI: string;
  /** @internal */ readonly isoNs: Namespace;
  /** @internal */ isoAttrs: Map<string, string> = new Map();
  /** @internal */ isoProps: Map<SyncedProp, string | boolean> = new Map();
  /** @internal */ isoStyle: WStyle | null = null;
  /** @internal */ isoClassList: WDOMTokenList | null = null;
  /** @internal */ isoDataset: Record<string, string | undefined> | null = null;
  /** @internal The offsets the last `scroll` event brought. */
  isoScroll = { top: 0, left: 0 };

  constructor(doc: WDocument, id: NodeId, localName: string, ns: Namespace) {
    super(doc, id);
    this.localName = localName;
    this.isoNs = ns;
    this.namespaceURI = ns === 'svg' ? SVG_NS : HTML_NS;
  }

  get tagName(): string {
    return this.isoNs === 'html' ? this.localName.toUpperCase() : this.localName;
  }
  get nodeName(): string {
    return this.tagName;
  }
  get nodeValue(): string | null {
    return null;
  }
  set nodeValue(_v: string | null) {}

  get attributes(): readonly { name: string; value: string }[] {
    return [...this.isoAttrs].map(([name, value]) => ({ name, value }));
  }
  getAttribute(name: string): string | null {
    return this.isoAttrs.get(this.isoAttrName(name)) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.isoAttrs.has(this.isoAttrName(name));
  }
  setAttribute(name: string, value: unknown): void {
    const n = this.isoAttrName(name);
    const v = str(value);
    if (this.isoAttrs.get(n) === v) return;
    this.isoAttrs.set(n, v);
    if (this.isoKnown) emit(this, ['attr', this.isoWire, n, v]);
  }
  removeAttribute(name: string): void {
    const n = this.isoAttrName(name);
    if (!this.isoAttrs.delete(n)) return;
    if (this.isoKnown) emit(this, ['attr', this.isoWire, n, null]);
  }
  /** @internal HTML attribute names are case-insensitive; SVG ones aren't. */
  isoAttrName(name: string): string {
    return this.isoNs === 'html' ? name.toLowerCase() : name;
  }

  get style(): WStyle {
    this.isoStyle ??= createStyle(this);
    return this.isoStyle;
  }

  get classList(): WDOMTokenList {
    this.isoClassList ??= new WDOMTokenList(this);
    return this.isoClassList;
  }

  get dataset(): Record<string, string | undefined> {
    this.isoDataset ??= createDataset(this);
    return this.isoDataset;
  }

  /**
   * Read only, and as of the last `scroll` event the element got: the host
   * owns scrolling. 0 until the element is scrolled and listens for `scroll`.
   */
  get scrollTop(): number {
    return this.isoScroll.top;
  }
  get scrollLeft(): number {
    return this.isoScroll.left;
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }
  set id(v: string) {
    this.setAttribute('id', v);
  }

  /** @internal */ isoSetProp(name: SyncedProp, value: string | boolean, record: boolean): void {
    if (this.isoProps.get(name) === value) return;
    this.isoProps.set(name, value);
    if (record && this.isoKnown) emit(this, ['prop', this.isoWire, name, value]);
  }
}

defineHandlers(WElement.prototype);

defineLayoutStubs(WElement.prototype);

/** The subtree as `insert` sends it. */
function serialize(n: WNode): SerializedNode {
  if (n instanceof WText) return { k: 'text', id: n.isoId, data: n.isoData };
  if (n instanceof WComment) return { k: 'comment', id: n.isoId, data: n.isoData };
  if (!(n instanceof WElement)) throw new TypeError('serialize: unknown node');
  return {
    k: 'el',
    id: n.isoId,
    tag: n.localName,
    ns: n.isoNs,
    attrs: [...n.isoAttrs],
    props: [...n.isoProps],
    listen: [...n.isoListeners.keys()],
    children: n.childNodes.map(serialize),
  };
}

/** Whether `n` or anything under it was rendered under a root other than `owner`. */
function ownedElsewhere(n: WNode, owner: Owner | null): boolean {
  if (n.isoOwner && n.isoOwner !== owner) return true;
  // A known subtree has one owner; only a detached one can hold strays.
  return !n.isoKnown && n.childNodes.some((c) => ownedElsewhere(c, owner));
}

function learn(n: WNode, core: Core, owner: Owner | null): void {
  n.isoKnown = true;
  n.isoOwner = owner;
  core.known.set(n.isoId, n);
  for (const c of n.childNodes) learn(c, core, owner);
}

export function forget(n: WNode, core: Core): void {
  n.isoKnown = false;
  core.known.delete(n.isoId);
  for (const c of n.childNodes) forget(c, core);
}
