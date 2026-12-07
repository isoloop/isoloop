/*
 * The deep freeze of watched values (ADR 0023, points 6 and 40). Kept in its
 * own module, and handed to the watch code as a hook, so a page that never
 * freezes doesn't carry it.
 */

/**
 * Freezes a value deeply, in place, and returns it. Plain objects and arrays
 * are frozen, and so is what they hold. The walk stops at a value that is
 * already frozen, which also makes it safe on cycles.
 *
 * What it leaves alone is a documented gap, with no copy made: typed arrays
 * and `DataView` (`ArrayBuffer.isView`) are skipped, since `Object.freeze`
 * throws on a typed array that isn't empty, and `ArrayBuffer`, `Map`, `Set`,
 * `Date`, `Blob` and `File` are not frozen. A skipped value doesn't stop its
 * parent from freezing.
 * @param value The value to freeze.
 * @returns The same value.
 * @internal
 */
export function deepFreeze<T>(value: T): T {
  const todo: unknown[] = [value];
  while (todo.length > 0) {
    const v = todo.pop();
    if (typeof v !== 'object' || v === null || Object.isFrozen(v) || ArrayBuffer.isView(v)) {
      continue;
    }
    if (!Array.isArray(v)) {
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) continue;
    }
    Object.freeze(v);
    for (const k of Reflect.ownKeys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (d && 'value' in d) todo.push(d.value);
    }
  }
  return value;
}
