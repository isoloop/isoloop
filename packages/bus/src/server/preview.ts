/*
 * Record previews for the inspection feed (ADR 0020, decision 3): a value as
 * JSON-like text, cut to a fixed length, so a devtools view never holds a
 * large record twice. Values are structured-cloneable, so this handles what
 * `JSON.stringify` can't: bigints, `undefined`, cycles, `Map`, `Set`,
 * `Date`, typed arrays, and stops writing once it has enough.
 */
import { PREVIEW_CHARS, type BusRecord, type RecordPreview } from '@isoloop/protocol';
import { blobBytes, estimateSize } from '../broker/size';

/** Typed arrays, `ArrayBuffer`s, `Blob`s and `File`s show their length, not their contents. */
const binary = (v: object): string | undefined => {
  if (v instanceof ArrayBuffer) return `ArrayBuffer(${v.byteLength})`;
  if (ArrayBuffer.isView(v)) {
    const len = 'length' in v && typeof v.length === 'number' ? v.length : v.byteLength;
    return `${v.constructor.name}(${len})`;
  }
  if (v instanceof Blob) return `${v.constructor.name}(${v.size})`;
  return undefined;
};

/** `value` as text, at most `max` characters. `truncated` when it was longer. */
export function previewText(
  value: unknown,
  max: number = PREVIEW_CHARS,
): { text: string; truncated: boolean } {
  let out = '';
  let full = false;
  const seen = new Set<object>();
  const put = (s: string): void => {
    if (full) return;
    if (out.length + s.length > max) {
      out += s.slice(0, max - out.length);
      full = true;
      return;
    }
    out += s;
  };
  const walk = (v: unknown): void => {
    if (full) return;
    switch (typeof v) {
      case 'string':
        put(JSON.stringify(v.length > max ? v.slice(0, max) : v));
        if (v.length > max) full = true;
        return;
      case 'number':
        put(String(v));
        return;
      case 'bigint':
        put(`${v}n`);
        return;
      case 'boolean':
        put(String(v));
        return;
      case 'undefined':
        put('undefined');
        return;
      case 'symbol':
      case 'function':
        put('null');
        return;
      case 'object':
        break;
    }
    if (v === null) {
      put('null');
      return;
    }
    if (seen.has(v)) {
      put('[Circular]');
      return;
    }
    const bin = binary(v);
    if (bin !== undefined) {
      put(bin);
      return;
    }
    if (v instanceof Date) {
      put(Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString());
      return;
    }
    if (v instanceof RegExp) {
      put(String(v));
      return;
    }
    seen.add(v);
    if (Array.isArray(v)) {
      put('[');
      v.forEach((x, i) => {
        if (i > 0) put(',');
        walk(x);
      });
      put(']');
    } else if (v instanceof Map) {
      put('Map{');
      let i = 0;
      for (const [k, x] of v) {
        if (full) break;
        if (i++ > 0) put(',');
        walk(k);
        put('=>');
        walk(x);
      }
      put('}');
    } else if (v instanceof Set) {
      put('Set[');
      let i = 0;
      for (const x of v) {
        if (full) break;
        if (i++ > 0) put(',');
        walk(x);
      }
      put(']');
    } else if (v instanceof Error) {
      put(JSON.stringify(`${v.name}: ${v.message}`));
    } else {
      put('{');
      let i = 0;
      for (const k of Object.keys(v)) {
        if (full) break;
        if (i++ > 0) put(',');
        put(JSON.stringify(k));
        put(':');
        walk(Reflect.get(v, k));
      }
      put('}');
    }
    seen.delete(v);
  };
  walk(value);
  return { text: out, truncated: full };
}

/**
 * What `read` makes of a value, or `otherwise` when reading the value throws.
 * Only a schema's output can do that, with a getter or a proxy.
 */
const readable = <T>(read: () => T, otherwise: T): T => {
  try {
    return read();
  } catch {
    return otherwise;
  }
};

/** A retained record as the inspection feed shows it. */
export function recordPreview(topic: string, r: BusRecord, bytes?: number): RecordPreview {
  const { text, truncated } = readable(() => previewText(r.value), {
    text: '[Unreadable]',
    truncated: false,
  });
  const blobs = readable(() => blobBytes(r.value), 0);
  return {
    topic,
    offset: r.offset,
    ...(r.key === undefined ? {} : { key: r.key }),
    ts: r.ts,
    producer: r.producer,
    ...(r.req === undefined ? {} : { req: r.req }),
    bytes: bytes ?? readable(() => estimateSize(r.value), 0),
    ...(blobs === 0 ? {} : { blobBytes: blobs }),
    preview: text,
    truncated,
  };
}
