import { WElement } from './dom';
import { str } from './event-target';

export class WHTMLElement extends WElement {}
export class WSVGElement extends WElement {}
/** Only for `instanceof` checks; never created by the host (the registry drops iframes). */
export class WHTMLIFrameElement extends WHTMLElement {}

export class WHTMLInputElement extends WHTMLElement {
  get value(): string {
    const v = this.isoProps.get('value');
    return typeof v === 'string' ? v : (this.getAttribute('value') ?? '');
  }
  set value(v: unknown) {
    this.isoSetProp('value', str(v), true);
  }
  get checked(): boolean {
    const v = this.isoProps.get('checked');
    return typeof v === 'boolean' ? v : this.hasAttribute('checked');
  }
  set checked(v: unknown) {
    this.isoSetProp('checked', Boolean(v), true);
  }
  get defaultValue(): string {
    return this.getAttribute('value') ?? '';
  }
  set defaultValue(v: string) {
    this.setAttribute('value', v);
  }
  get defaultChecked(): boolean {
    return this.hasAttribute('checked');
  }
  set defaultChecked(v: boolean) {
    if (v) this.setAttribute('checked', '');
    else this.removeAttribute('checked');
  }
  get name(): string {
    return this.getAttribute('name') ?? '';
  }
  set name(v: string) {
    this.setAttribute('name', v);
  }
  get type(): string {
    return this.getAttribute('type') ?? 'text';
  }
  set type(v: string) {
    this.setAttribute('type', v);
  }
}

export class WHTMLTextAreaElement extends WHTMLElement {
  get value(): string {
    const v = this.isoProps.get('value');
    return typeof v === 'string' ? v : this.textContent;
  }
  set value(v: unknown) {
    this.isoSetProp('value', str(v), true);
  }
  get defaultValue(): string {
    return this.textContent;
  }
  set defaultValue(v: string) {
    this.textContent = v;
  }
  get name(): string {
    return this.getAttribute('name') ?? '';
  }
  set name(v: string) {
    this.setAttribute('name', v);
  }
}

export class WHTMLSelectElement extends WHTMLElement {
  /** The `<option>`s under the select, `<optgroup>`s included, in tree order. React walks it. */
  get options(): readonly WHTMLOptionElement[] {
    const out: WHTMLOptionElement[] = [];
    const walk = (el: WElement) => {
      for (const c of el.children) {
        if (c instanceof WHTMLOptionElement) out.push(c);
        else if (c.localName === 'optgroup') walk(c);
      }
    };
    walk(this);
    return out;
  }
  get multiple(): boolean {
    return this.hasAttribute('multiple');
  }
  set multiple(v: unknown) {
    if (v) this.setAttribute('multiple', '');
    else this.removeAttribute('multiple');
  }
  get value(): string {
    const v = this.isoProps.get('value');
    return typeof v === 'string' ? v : '';
  }
  set value(v: unknown) {
    this.isoSetProp('value', str(v), true);
  }
  get name(): string {
    return this.getAttribute('name') ?? '';
  }
  set name(v: string) {
    this.setAttribute('name', v);
  }
}

export class WHTMLOptionElement extends WHTMLElement {
  /** The `value` attribute, or the text when there's none, as in the DOM. */
  get value(): string {
    return this.getAttribute('value') ?? this.textContent;
  }
  set value(v: unknown) {
    this.setAttribute('value', v);
  }
  get selected(): boolean {
    const v = this.isoProps.get('selected');
    return typeof v === 'boolean' ? v : this.hasAttribute('selected');
  }
  set selected(v: unknown) {
    this.isoSetProp('selected', Boolean(v), true);
  }
  get defaultSelected(): boolean {
    return this.hasAttribute('selected');
  }
  set defaultSelected(v: unknown) {
    if (v) this.setAttribute('selected', '');
    else this.removeAttribute('selected');
  }
  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }
  set disabled(v: unknown) {
    if (v) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }
}
