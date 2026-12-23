/*
 * The deep freeze of watched values (ADR 0023, points 6 and 40). Kept in its
 * own module, and handed to the watch code as a hook, so a page that never
 * freezes doesn't carry it.
 */

/**
 * Freezes a value deeply, in place, and returns it. Plain objects and arrays
 * are frozen, and so is what they hold. A `Map` or `Set` is walked but not
 * frozen: its keys, values and members are frozen, while `set`, `add`,
 * `delete` and `clear` still change it. The walk stops at a plain object or
 * array that is already frozen and enters each `Map` or `Set` once, even a
 * frozen one, which makes it safe on cycles. It reads their entries with the
 * built-in iterators, so a subclass's own can't change what it walks.
 *
 * Only plain objects and arrays are frozen, including the plain objects and
 * arrays that `Map`s and `Set`s hold; anything else is left as it is, with no
 * copy made. Typed arrays and
 * `DataView` (`ArrayBuffer.isView`) are skipped, since `Object.freeze` throws
 * on a typed array that isn't empty. `ArrayBuffer`, `Date`, `RegExp`, `Blob`,
 * `File` and other objects are not frozen, nor walked. An `Error` isn't
 * either, so what its `cause` holds is frozen only if the value also reaches
 * it through a plain object, an array, a `Map` or a `Set`. A skipped value
 * doesn't stop its parent from freezing.
 * @param value The value to freeze.
 * @returns The same value.
 * @internal
 */
export function deepFreeze<T>(value: T): T {
  const todo: unknown[] = [value];
  // The `Map`s and `Set`s entered so far, made only when the walk meets one.
  let entered: WeakSet<object> | undefined;
  while (todo.length > 0) {
    const v = todo.pop();
    if (typeof v !== 'object' || v === null || ArrayBuffer.isView(v)) continue;
    if (!Array.isArray(v)) {
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        // Before the frozen test: a frozen `Map` or `Set` can still hold
        // values that aren't, and an empty one that isn't extensible counts
        // as frozen while `set` and `add` still fill it.
        if (v instanceof Map || v instanceof Set) {
          entered ??= new WeakSet();
          if (entered.has(v)) continue;
          entered.add(v);
          // The built-in iterators, not a subclass's.
          if (v instanceof Map) {
            for (const [k, x] of Map.prototype.entries.call(v)) todo.push(k, x);
          } else {
            for (const x of Set.prototype.values.call(v)) todo.push(x);
          }
        }
        continue;
      }
    }
    if (Object.isFrozen(v)) continue;
    Object.freeze(v);
    for (const k of Reflect.ownKeys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (d && 'value' in d) todo.push(d.value);
    }
  }
  return value;
}
