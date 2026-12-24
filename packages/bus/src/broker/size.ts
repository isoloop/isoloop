/**
 * A rough structured size of a value in bytes, for `maxRecordBytes` (design
 * §6.1). Strings count two bytes per UTF-16 unit, numbers eight, object keys
 * like strings, plus a little per entry. Cycles count once. Cheap rather than
 * exact: it only has to tell a 1 KiB record from a 1 MiB one. A `Blob` or
 * `File` counts as a handle, about 8 bytes: its content isn't copied with the
 * record (`blobBytes` counts it).
 *
 * @internal
 */
export function estimateSize(value: unknown, limit: number = Infinity): number {
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  let size = 0;
  while (stack.length > 0 && size <= limit) {
    const v = stack.pop();
    switch (typeof v) {
      case 'string':
        size += 2 * v.length + 4;
        continue;
      case 'number':
      case 'bigint':
        size += 8;
        continue;
      case 'boolean':
      case 'undefined':
        size += 1;
        continue;
      case 'symbol':
      case 'function':
        continue;
      case 'object':
        break;
    }
    if (v === null) {
      size += 1;
      continue;
    }
    if (seen.has(v)) continue;
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      size += v.byteLength + 8;
    } else if (v instanceof ArrayBuffer) {
      size += v.byteLength + 8;
    } else if (Array.isArray(v)) {
      size += 8 + v.length;
      for (const x of v) stack.push(x);
    } else if (v instanceof Map) {
      size += 8;
      for (const [k, x] of v) stack.push(k, x);
    } else if (v instanceof Set) {
      size += 8;
      for (const x of v) stack.push(x);
    } else {
      size += 8;
      for (const [k, x] of Object.entries(v)) {
        size += 2 * k.length + 4;
        stack.push(x);
      }
    }
  }
  return size;
}

/**
 * The content bytes of every `Blob` and `File` in a value, which
 * `estimateSize` leaves out. Each object counts once. WebKit's structured clone
 * makes a new `Blob` for each place a value holds the same one, and nothing
 * tells such copies from different files of one size, so there it counts once
 * per place. Walks the whole value, so it's only for the inspection feed.
 *
 * @internal
 */
export function blobBytes(value: unknown): number {
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  let size = 0;
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null || seen.has(v)) continue;
    seen.add(v);
    if (v instanceof Blob) {
      size += v.size;
    } else if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) {
      continue;
    } else if (Array.isArray(v) || v instanceof Set) {
      for (const x of v) stack.push(x);
    } else if (v instanceof Map) {
      for (const [k, x] of v) stack.push(k, x);
    } else {
      for (const x of Object.values(v)) stack.push(x);
    }
  }
  return size;
}
