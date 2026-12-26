import { describe, expect, it } from 'vitest';
import { isDomBatch, ROOT_ID, type DomBatch, type DomRecord } from '../shared/records';
import { WElement, type WNode } from '../worker/dom';
import {
  WHTMLInputElement,
  WHTMLOptionElement,
  WHTMLSelectElement,
  WHTMLTextAreaElement,
  WSVGElement,
} from '../worker/elements';
import { createDom } from '../worker/recorder';
import { DOM_GLOBALS, install } from '../worker/install';

const noop = (): void => {};

function setup() {
  const batches: DomBatch[] = [];
  const dom = createDom({ onBatch: (b) => batches.push(b), schedule: () => {} });
  const records = (): DomRecord[] => {
    dom.flush();
    return batches.splice(0).flat();
  };
  return { dom, doc: dom.document, root: dom.root, records };
}

const el = (n: WNode | null): WElement => {
  if (!(n instanceof WElement)) throw new Error('not an element');
  return n;
};

describe('recording', () => {
  it('sends a subtree built while detached as one insert', () => {
    const { doc, root, records } = setup();
    const ul = doc.createElement('ul');
    for (const k of ['a', 'b']) {
      const li = doc.createElement('li');
      li.setAttribute('data-k', k);
      li.textContent = k;
      ul.appendChild(li);
    }
    ul.addEventListener('click', () => {});
    expect(records()).toEqual([]); // nothing is known yet
    root.appendChild(ul);
    const rs = records();
    expect(rs).toHaveLength(1);
    const [insert] = rs;
    expect(insert?.[0]).toBe('insert');
    expect(insert?.[1]).toBe(ROOT_ID);
    expect(insert?.[3]).toBeNull();
    expect(insert?.[2]).toMatchObject({
      k: 'el',
      tag: 'ul',
      ns: 'html',
      listen: ['click'],
      children: [
        { k: 'el', tag: 'li', attrs: [['data-k', 'a']], children: [{ k: 'text', data: 'a' }] },
        { k: 'el', tag: 'li', attrs: [['data-k', 'b']], children: [{ k: 'text', data: 'b' }] },
      ],
    });
  });

  it('records a move inside the tree as one move record', () => {
    const { doc, root, dom, records } = setup();
    const [a, b, c] = ['a', 'b', 'c'].map((t) => {
      const s = doc.createElement('span');
      s.textContent = t;
      root.appendChild(s);
      return s;
    });
    if (!a || !b || !c) throw new Error('setup');
    records();
    root.insertBefore(c, a);
    expect(records()).toEqual([['move', ROOT_ID, dom.idOf(c), dom.idOf(a)]]);
    expect(root.childNodes.map((n) => n.textContent)).toEqual(['c', 'a', 'b']);
    root.appendChild(c);
    expect(records()).toEqual([['move', ROOT_ID, dom.idOf(c), null]]);
  });

  it('records text, attribute, property and listener changes on known nodes', () => {
    const { doc, root, dom, records } = setup();
    const input = doc.createElement('input');
    const t = doc.createTextNode('x');
    root.append(input, t);
    records();
    const id = dom.idOf(input);
    t.data = 'y';
    input.setAttribute('Title', 'T');
    input.removeAttribute('title');
    input.removeAttribute('title'); // already gone: no record
    if (!(input instanceof WHTMLInputElement)) throw new Error('not an input');
    input.value = 'v';
    input.value = 'v'; // unchanged: no record
    input.checked = true;
    input.addEventListener('input', noop);
    input.addEventListener('input', () => {}); // second listener: no record
    input.removeEventListener('input', noop);
    expect(records()).toEqual([
      ['text', dom.idOf(t), 'y'],
      ['attr', id, 'title', 'T'],
      ['attr', id, 'title', null],
      ['prop', id, 'value', 'v'],
      ['prop', id, 'checked', true],
      ['listen', id, 'input', true],
    ]);
  });

  it('removing a node records remove once and forgets its subtree', () => {
    const { doc, root, dom, records } = setup();
    const p = doc.createElement('p');
    const t = doc.createTextNode('x');
    p.appendChild(t);
    root.appendChild(p);
    records();
    p.remove();
    t.data = 'changed while detached';
    expect(records()).toEqual([['remove', dom.idOf(p)]]);
    root.appendChild(p);
    const [rec] = records();
    expect(rec?.[0]).toBe('insert');
    expect(JSON.stringify(rec)).toContain('changed while detached');
  });

  it('batches survive structuredClone unchanged', () => {
    const { doc, root, records } = setup();
    const div = doc.createElement('div');
    div.style.setProperty('--x', '1');
    div.addEventListener('click', () => {});
    root.appendChild(div);
    const rs = records();
    expect(structuredClone(rs)).toEqual(rs);
    expect(JSON.parse(JSON.stringify(rs))).toEqual(rs);
  });

  it('schedules one flush per batch', () => {
    const flushes: (() => void)[] = [];
    const batches: DomBatch[] = [];
    const dom = createDom({ onBatch: (b) => batches.push(b), schedule: (f) => flushes.push(f) });
    const a = dom.document.createElement('a');
    dom.root.appendChild(a);
    a.setAttribute('href', '/x');
    expect(flushes).toHaveLength(1);
    flushes[0]?.();
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(2);
  });
});

describe('the subset', () => {
  it('keeps siblings, children and text consistent', () => {
    const { doc, root } = setup();
    root.append('a', doc.createElement('b'), 'c');
    expect(root.childNodes).toHaveLength(3);
    expect(root.children.map((c) => c.localName)).toEqual(['b']);
    expect(root.firstChild?.nextSibling?.nodeName).toBe('B');
    expect(root.lastChild?.previousSibling?.nodeType).toBe(1);
    expect(root.textContent).toBe('ac');
    root.replaceChildren('only');
    expect(root.textContent).toBe('only');
    expect(root.firstChild?.parentNode).toBe(root);
  });

  it('refuses cycles and foreign reference nodes', () => {
    const { doc, root } = setup();
    const a = doc.createElement('div');
    const b = doc.createElement('div');
    a.appendChild(b);
    expect(() => b.appendChild(a)).toThrow(/cycle/);
    expect(() => root.insertBefore(doc.createElement('i'), b)).toThrow(/reference/);
  });

  it('style writes, setProperty and cssText become the style attribute', () => {
    const { doc } = setup();
    const p = doc.createElement('p');
    p.style['backgroundColor'] = 'red';
    p.style.setProperty('--gap', '2px');
    expect(p.getAttribute('style')).toBe('background-color: red; --gap: 2px;');
    expect(p.style['backgroundColor']).toBe('red');
    p.style.removeProperty('background-color');
    p.style.setProperty('--gap', null);
    expect(p.hasAttribute('style')).toBe(false);
    p.style.cssText = 'color: blue; margin: 0';
    expect(p.getAttribute('style')).toBe('color: blue; margin: 0;');
  });

  it('creates the classes frameworks check with instanceof', () => {
    const { doc } = setup();
    expect(DOM_GLOBALS['HTMLInputElement']).toBe(WHTMLInputElement);
    expect(DOM_GLOBALS['SVGElement']).toBe(WSVGElement);
    expect(doc.createElement('INPUT')).toBeInstanceOf(WHTMLInputElement);
    expect(doc.createElement('textarea')).toBeInstanceOf(WHTMLTextAreaElement);
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
    expect(svg).toBeInstanceOf(WSVGElement);
    expect(svg.tagName).toBe('linearGradient');
    expect(doc.createElement('div').tagName).toBe('DIV');
    expect(() => doc.createElementNS('http://www.w3.org/1998/Math/MathML', 'math')).toThrow();
  });

  it('install() exposes document, window and the DOM classes on a scope', () => {
    const { dom } = setup();
    const scope: Record<string, unknown> = {};
    install(dom, scope);
    expect(scope['document']).toBe(dom.document);
    expect(scope['window']).toBe(scope);
    expect(scope['HTMLIFrameElement']).toBeTypeOf('function');
    expect(dom.document.defaultView).toBe(scope);
  });
});

describe('what the usage logs asked for (M3a task 2)', () => {
  it('select.options walks options and optgroups; option members reflect attributes', () => {
    const { dom: d, doc, root, records } = setup();
    const dom = (n: WNode) => d.idOf(n);
    const select = doc.createElement('select');
    if (!(select instanceof WHTMLSelectElement)) throw new Error('not a select');
    const a = doc.createElement('option');
    a.textContent = 'A';
    const group = doc.createElement('optgroup');
    const b = doc.createElement('option');
    b.setAttribute('value', 'bee');
    group.append(b);
    select.append(a, group);
    root.append(select);
    records();
    expect(select.options).toEqual([a, b]);
    if (!(a instanceof WHTMLOptionElement) || !(b instanceof WHTMLOptionElement)) {
      throw new Error('not options');
    }
    expect([a.value, b.value]).toEqual(['A', 'bee']);
    a.value = 'ay';
    a.defaultSelected = true;
    b.disabled = true;
    select.multiple = true;
    expect(records()).toEqual([
      ['attr', dom(a), 'value', 'ay'],
      ['attr', dom(a), 'selected', ''],
      ['attr', dom(b), 'disabled', ''],
      ['attr', dom(select), 'multiple', ''],
    ]);
    expect([a.defaultSelected, b.disabled, select.multiple]).toEqual([true, true, true]);
  });

  it('reports elements inserted into document.head, and records nothing for them', () => {
    const batches: DomBatch[] = [];
    const head: string[] = [];
    const dom = createDom({
      onBatch: (b) => batches.push(b),
      schedule: () => {},
      onHead: (tag) => head.push(tag),
    });
    const doc = dom.document;
    doc.head.insertBefore(doc.createElement('title'), null);
    doc.head.appendChild(doc.createElement('meta'));
    doc.head.appendChild(doc.createTextNode('ignored'));
    doc.body.appendChild(doc.createElement('title'));
    dom.flush();
    expect(head).toEqual(['title', 'meta']);
    expect(batches).toEqual([]);
  });

  it('document.head is detached, and querySelector finds `head > title` in it', () => {
    const { doc, records } = setup();
    expect(doc.ownerDocument).toBe(null);
    expect(doc.querySelector('head > title')).toBe(null);
    const title = doc.createElement('title');
    doc.head.insertBefore(title, null);
    expect(doc.querySelector('head > title')).toBe(title);
    expect(doc.querySelector('title')).toBe(title);
    expect(doc.querySelector('body > title')).toBe(null);
    expect(records()).toEqual([]);
    expect(() => doc.querySelector('.cls')).toThrow(/isn't supported/);
  });
});

describe('text data', () => {
  it('createTextNode converts its data to a string, as the DOM does (Preact passes numbers)', () => {
    const { doc, root, records } = setup();
    root.append(doc.createTextNode(0), doc.createTextNode(null));
    const [first, second] = records();
    expect(first).toMatchObject(['insert', ROOT_ID, { k: 'text', data: '0' }, null]);
    expect(second).toMatchObject(['insert', ROOT_ID, { k: 'text', data: 'null' }, null]);
  });
});

describe('setValue (M3a task 6)', () => {
  it('records a forced value as a prop record with force, even when the worker holds it', () => {
    const { dom: d, doc, root, records } = setup();
    const input = doc.createElement('input');
    root.append(input);
    records();
    d.setValue(input, 'a');
    d.setValue(input, 'a', { force: true });
    d.setValue(input, 'b', { force: true });
    const id = d.idOf(input);
    expect(records()).toEqual([
      ['prop', id, 'value', 'a'],
      ['prop', id, 'value', 'a', true],
      ['prop', id, 'value', 'b', true],
    ]);
    expect(isDomBatch([['prop', id, 'value', 'b', true]])).toBe(true);
    expect(isDomBatch([['prop', id, 'value', 'b', false]])).toBe(false);
    expect(() => d.setValue(doc.createElement('div'), 'x')).toThrow(/not an input/);
  });
});

describe('deliver', () => {
  it('dispatches with capture and bubble, and syncs value without echoing a record', () => {
    const { doc, root, dom, records } = setup();
    const form = doc.createElement('form');
    const input = doc.createElement('input');
    form.appendChild(input);
    root.appendChild(form);
    const seen: string[] = [];
    root.addEventListener('input', () => seen.push('root capture'), true);
    form.addEventListener('input', (e) => seen.push(`form bubble ${e.eventPhase}`));
    input.addEventListener('input', (e) => {
      const t = e.target;
      seen.push(`input ${t instanceof WHTMLInputElement ? t.value : '?'}`);
    });
    records();
    dom.deliver({
      type: 'input',
      target: dom.idOf(input),
      currentTargets: [dom.idOf(input)],
      value: 'typed',
      mods: { alt: false, ctrl: false, meta: false, shift: true },
    });
    expect(seen).toEqual(['root capture', 'input typed', 'form bubble 3']);
    expect(records()).toEqual([]);
    if (!(input instanceof WHTMLInputElement)) throw new Error('not an input');
    input.value = 'typed'; // a controlled input writing back the same value
    expect(records()).toEqual([]);
  });

  it('mirrors scroll offsets on the element, and scroll does not bubble', () => {
    const { doc, root, dom } = setup();
    const box = el(doc.createElement('div'));
    root.appendChild(box);
    const seen: string[] = [];
    box.addEventListener('scroll', (e) => {
      const t = e.currentTarget;
      seen.push(`box ${t instanceof WElement ? t.scrollTop : '?'}`);
    });
    root.addEventListener('scroll', () => seen.push('root'));
    expect(box.scrollTop).toBe(0);
    dom.deliver({
      type: 'scroll',
      target: dom.idOf(box),
      currentTargets: [dom.idOf(box)],
      scrollTop: 440,
      scrollLeft: 3,
      mods: { alt: false, ctrl: false, meta: false, shift: false },
    });
    expect(seen).toEqual(['box 440']);
    expect([box.scrollTop, box.scrollLeft]).toEqual([440, 3]);
  });

  it('stopPropagation stops the bubble', () => {
    const { doc, root, dom } = setup();
    const b = doc.createElement('button');
    root.appendChild(b);
    const seen: string[] = [];
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      seen.push('button');
    });
    root.addEventListener('click', () => seen.push('root'));
    dom.deliver({
      type: 'click',
      target: dom.idOf(b),
      currentTargets: [],
      mods: { alt: false, ctrl: false, meta: false, shift: false },
    });
    expect(seen).toEqual(['button']);
  });

  it('ignores events for nodes the host shouldn’t know', () => {
    const { doc, dom } = setup();
    const detached = el(doc.createElement('button'));
    let hit = false;
    detached.addEventListener('click', () => {
      hit = true;
    });
    dom.deliver({
      type: 'click',
      target: dom.idOf(detached),
      currentTargets: [],
      mods: { alt: false, ctrl: false, meta: false, shift: false },
    });
    expect(hit).toBe(false);
  });
});

function pool() {
  const dom = createDom({ onBatch: noop, schedule: () => {} });
  const member = () => {
    const batches: DomBatch[] = [];
    const r = dom.addRoot({ onBatch: (b) => batches.push(b), schedule: () => {} });
    const records = (): DomRecord[] => {
      r.flush();
      return batches.splice(0).flat();
    };
    return { r, records };
  };
  return { dom, doc: dom.document, a: member(), b: member() };
}

describe('a root per member (ADR 0015, M2d task 2)', () => {
  it('sends each root its own records, with the root as ROOT_ID', () => {
    const { doc, a, b } = pool();
    const pa = doc.createElement('p');
    pa.textContent = 'a';
    a.r.root.appendChild(pa);
    const pb = doc.createElement('p');
    pb.textContent = 'b';
    b.r.root.appendChild(pb);
    pa.setAttribute('data-x', '1');
    const ra = a.records();
    const rb = b.records();
    expect(ra.map((r) => r[0])).toEqual(['insert', 'attr']);
    expect(rb.map((r) => r[0])).toEqual(['insert']);
    expect(ra[0]?.[1]).toBe(ROOT_ID);
    expect(rb[0]?.[1]).toBe(ROOT_ID);
    expect(JSON.stringify(ra)).not.toContain('"b"');
    expect(JSON.stringify(rb)).not.toContain('"a"');
    // Ids are the document's, so the two roots never share one.
    expect(a.r.idOf(pa)).toBe(pa.isoId);
    expect(b.r.idOf(pa)).toBeUndefined();
    expect(a.r.idOf(a.r.root)).toBe(ROOT_ID);
    expect(a.r.root.isoId).not.toBe(b.r.root.isoId);
  });

  it('records a listener on the root against ROOT_ID', () => {
    const { a } = pool();
    a.r.root.addEventListener('click', noop);
    expect(a.records()).toEqual([['listen', ROOT_ID, 'click', true]]);
  });

  it("throws when a node moves to another member's root, and sends nothing", () => {
    const { doc, a, b } = pool();
    const p = doc.createElement('p');
    a.r.root.appendChild(p);
    a.records();
    expect(() => b.r.root.appendChild(p)).toThrow(/another member's root/);
    expect(p.parentNode).toBe(a.r.root);
    expect(a.records()).toEqual([]);
    expect(b.records()).toEqual([]);
    // Taken out first, then put under the other root: still refused.
    a.r.root.removeChild(p);
    a.records();
    expect(() => b.r.root.appendChild(p)).toThrow(/another member's root/);
    // Also when it comes in inside a detached subtree.
    const box = doc.createElement('div');
    box.appendChild(p);
    expect(() => b.r.root.appendChild(box)).toThrow(/another member's root/);
    // Back under its own root is fine.
    a.r.root.appendChild(box);
    expect(a.records().map((r) => r[0])).toEqual(['insert']);
  });

  it('adopts a node made through the shared document into the root it joins', () => {
    const { doc, b } = pool();
    const span = doc.createElement('span');
    b.r.root.appendChild(span);
    expect(b.records()[0]?.[0]).toBe('insert');
    expect(b.r.idOf(span)).toBe(span.isoId);
  });

  it("delivers a root's events, ROOT_ID to the root, and ignores other members' nodes", () => {
    const { doc, a, b } = pool();
    const pa = doc.createElement('p');
    a.r.root.appendChild(pa);
    const seen: string[] = [];
    pa.addEventListener('click', () => seen.push('pa'));
    a.r.root.addEventListener('click', () => seen.push('root a'));
    const mods = { alt: false, ctrl: false, meta: false, shift: false };
    a.r.deliver({ type: 'click', target: pa.isoId, currentTargets: [], mods });
    a.r.deliver({ type: 'click', target: ROOT_ID, currentTargets: [], mods });
    b.r.deliver({ type: 'click', target: pa.isoId, currentTargets: [], mods });
    expect(seen).toEqual(['pa', 'root a', 'root a']);
  });

  it('finds ids under every root', () => {
    const { doc, a, b } = pool();
    const x = doc.createElement('i');
    x.setAttribute('id', 'x');
    b.r.root.appendChild(x);
    a.r.root.appendChild(doc.createElement('b'));
    expect(doc.getElementById('x')).toBe(x);
  });

  it('stops sending and forgets its nodes once disposed', () => {
    const { doc, a } = pool();
    const p = doc.createElement('p');
    a.r.root.appendChild(p);
    a.records();
    a.r.dispose();
    p.setAttribute('data-x', '1');
    expect(a.records()).toEqual([]);
    expect(a.r.idOf(p)).toBeUndefined();
    expect(doc.getElementById('x')).toBeNull();
  });
});
