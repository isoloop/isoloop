import {
  ROOT_ID,
  type DomBatch,
  type DomEvent,
  type DomRecord,
  type NodeId,
} from '../shared/records';
import { WDocument } from './document';
import { type Core, type Owner, WElement, type WNode, emit, forget } from './dom';
import {
  WHTMLElement,
  WHTMLInputElement,
  WHTMLSelectElement,
  WHTMLTextAreaElement,
} from './elements';

/** @internal */
export type WorkerDomOptions = {
  /** Receives each batch, in order. */
  onBatch(batch: DomBatch): void;
  /** Called once per batch with the flush to run; default `queueMicrotask`. */
  schedule?: (flush: () => void) => void;
  /**
   * An element was inserted into `document.head` (React 19 hoists `<title>`,
   * `<meta>` and `<link>` there). The bridge doesn't render the head; the
   * runtime tells the host, which warns in `dev`.
   */
  onHead?: (tag: string) => void;
};

/**
 * The worker-side DOM of one isolate: the subset a framework renders into,
 * which records every change as batches for the host to apply.
 */
export interface WorkerDom {
  /** The subset's `document`, which `install()` makes the worker's own. */
  readonly document: WDocument;
  /** The isolate's render root; the host maps it to the surface. */
  readonly root: WElement;
  /** Sends pending records now, if any. */
  flush(): void;
  /**
   * Dispatches an event from the host to the node it names, with capture and
   * bubble in the worker.
   *
   * @param event The event as the host sent it.
   */
  deliver(event: DomEvent): void;
  /**
   * The id of a node, for tests and host calls.
   *
   * @param node A node of this document.
   * @returns Its id in this document, which records and events use.
   */
  idOf(node: WNode): NodeId;
  /**
   * Sets an input's, textarea's or select's `value`. With `force`, the host
   * applies it even while the user is focused on a host-owned input, and
   * keeps the caret at its end; it's recorded even if the worker already
   * holds that value, since what the user typed may differ.
   *
   * @param node An input, textarea or select.
   * @param value The new value.
   * @param opts `force`: apply it even to a focused host-owned input. Default `false`.
   * @throws {TypeError} when `node` isn't an input, textarea or select.
   */
  setValue(node: WNode, value: string, opts?: { force?: boolean }): void;
  /**
   * Adds another render root to this document, with its own batches: one per
   * visual member of a pool. Its surface knows it as `ROOT_ID`.
   *
   * @param opts Where the new root's batches go.
   * @returns The new root.
   */
  addRoot(opts: RootOptions): RenderRoot;
}

/** Options for `WorkerDom.addRoot()`. */
export type RootOptions = {
  /** Receives this root's batches, in order. Required. */
  onBatch(batch: DomBatch): void;
  /** Called once per batch with the flush to run. Default: `queueMicrotask`. */
  schedule?: (flush: () => void) => void;
};

/** One member's render root in a shared document. */
export interface RenderRoot {
  /** The root element, which this member's framework renders into. */
  readonly root: WElement;
  /** Sends this root's pending records now, if any. */
  flush(): void;
  /**
   * Dispatches an event from this root's surface; `ROOT_ID` names the root.
   *
   * @param event The event as the host sent it.
   */
  deliver(event: DomEvent): void;
  /**
   * The id this root's surface knows `node` by.
   *
   * @param node A node of this document.
   * @returns Its id, or `undefined` if it isn't rendered under this root.
   */
  idOf(node: WNode): NodeId | undefined;
  /**
   * Sets a control's `value`, as `WorkerDom.setValue()` does, for this root.
   *
   * @param node An input, textarea or select under this root.
   * @param value The new value.
   * @param opts `force`: apply it even to a focused host-owned input. Default `false`.
   * @throws {TypeError} when `node` isn't rendered under this root, or isn't an input, textarea or select.
   */
  setValue(node: WNode, value: string, opts?: { force?: boolean }): void;
  /** Stops sending this root's records and forgets its nodes: the member stopped. */
  dispose(): void;
}

const isControl = (
  node: WNode,
): node is WHTMLInputElement | WHTMLTextAreaElement | WHTMLSelectElement =>
  node instanceof WHTMLInputElement ||
  node instanceof WHTMLTextAreaElement ||
  node instanceof WHTMLSelectElement;

function setValueOf(node: WNode, value: string, o: { force?: boolean }): void {
  if (!isControl(node)) throw new TypeError('setValue: not an input, textarea or select');
  if (!o.force) {
    node.value = value;
    return;
  }
  node.isoSetProp('value', value, false);
  if (node.isoKnown) emit(node, ['prop', node.isoWire, 'value', value, true]);
}

function deliverTo(node: WNode | undefined, event: DomEvent): void {
  if (!node) return;
  // The host already shows what the user typed; sync it without echoing a record.
  if (isControl(node) && event.value !== undefined) node.isoSetProp('value', event.value, false);
  if (node instanceof WHTMLInputElement && event.checked !== undefined)
    node.isoSetProp('checked', event.checked, false);
  if (event.type === 'scroll' && node instanceof WElement) {
    node.isoScroll = { top: event.scrollTop ?? 0, left: event.scrollLeft ?? 0 };
  }
  node.dispatchEvent(toEvent(event));
}

/** A root's recorder: records batched per microtask (or `schedule`) into `onBatch`. */
function recorder(
  root: WElement,
  onBatch: (batch: DomBatch) => void,
  schedule: (flush: () => void) => void,
): { owner: Owner; flush: () => void; stop: () => void } {
  let pending: DomRecord[] = [];
  let scheduled = false;
  let live = true;
  const flush = (): void => {
    scheduled = false;
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    if (live) onBatch(batch);
  };
  const owner: Owner = {
    root,
    push(r) {
      if (!live) return;
      pending.push(r);
      if (!scheduled) {
        scheduled = true;
        schedule(flush);
      }
    },
  };
  return {
    owner,
    flush,
    stop: () => {
      live = false;
      pending = [];
    },
  };
}

/** @internal */
export function createDom(opts: WorkerDomOptions): WorkerDom {
  const schedule = opts.schedule ?? ((fn: () => void) => queueMicrotask(fn));
  const core: Core = {
    roots: new Set(),
    nextId: ROOT_ID + 1,
    known: new Map(),
    onHead: opts.onHead ?? (() => {}),
  };
  const document = new WDocument(core);
  const makeRoot = (id: NodeId): WHTMLElement => {
    const root = new WHTMLElement(document, id, 'iso-root', 'html');
    root.isoKnown = true;
    core.known.set(id, root);
    core.roots.add(root);
    return root;
  };
  const root = makeRoot(ROOT_ID);
  const main = recorder(root, (b) => opts.onBatch(b), schedule);
  root.isoOwner = main.owner;

  return {
    document,
    root,
    flush: main.flush,
    idOf: (node) => node.isoId,
    setValue: (node, value, o = {}) => setValueOf(node, value, o),
    deliver: (event) => deliverTo(core.known.get(event.target), event),
    addRoot(o) {
      const member = makeRoot(core.nextId++);
      const rec = recorder(member, (b) => o.onBatch(b), o.schedule ?? schedule);
      member.isoOwner = rec.owner;
      const mine = (node: WNode | undefined): WNode | undefined =>
        node?.isoKnown && node.isoOwner === rec.owner ? node : undefined;
      return {
        root: member,
        flush: rec.flush,
        idOf: (node) => (mine(node) ? node.isoWire : undefined),
        setValue(node, value, so = {}) {
          if (node.isoOwner && node.isoOwner !== rec.owner)
            throw new TypeError("setValue: not a node of this member's root");
          setValueOf(node, value, so);
        },
        deliver: (event) =>
          deliverTo(mine(event.target === ROOT_ID ? member : core.known.get(event.target)), event),
        dispose() {
          rec.stop();
          core.roots.delete(member);
          forget(member, core);
        },
      };
    },
  };
}

/** A real `Event` with the fields frameworks read from mouse and keyboard events. */
function toEvent(e: DomEvent): Event {
  // `scroll` doesn't bubble, as in the DOM.
  const ev = new Event(e.type, { bubbles: e.type !== 'scroll', cancelable: true });
  const mods: Record<string, boolean> = {
    Alt: e.mods.alt,
    Control: e.mods.ctrl,
    Meta: e.mods.meta,
    Shift: e.mods.shift,
  };
  // `isTrusted` stays false: it's an unforgeable own property of every Event.
  Object.defineProperties(ev, {
    altKey: { value: e.mods.alt },
    ctrlKey: { value: e.mods.ctrl },
    metaKey: { value: e.mods.meta },
    shiftKey: { value: e.mods.shift },
    getModifierState: { value: (k: string) => mods[k] ?? false },
    key: { value: e.key },
    code: { value: e.code },
    button: { value: e.button ?? 0 },
    clientX: { value: e.x ?? 0 },
    clientY: { value: e.y ?? 0 },
    // `resize` on a transferred canvas (design §4.7).
    width: { value: e.width },
    height: { value: e.height },
  });
  return ev;
}
