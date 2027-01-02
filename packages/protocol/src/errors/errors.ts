// Design §3, §4.7, §6.1, §6.3; ADRs 0002, 0003, 0007, 0008.
/** Every error code the bus and the host answer with. */
export const ERROR_CODES = [
  // Handshake
  'protocol_mismatch',
  // Host calls
  'timeout',
  'no_surface',
  'forbidden',
  /** The node id names no rendered node (it was removed, or never existed). */
  'not_found',
  /** The method isn't one this host knows. */
  'unsupported',
  // Routing (ADR 0002)
  'cross_origin',
  'routing_disabled',
  'navigate_failed',
  // Broker
  'unknown_topic',
  'too_large',
  'invalid',
  'not_encodable',
  /** The origin's storage is full: persistent publishes reject, memory topics carry on. */
  'quota_exceeded',
  'bus_unavailable',
  'not_requestable',
  'already_replied',
  'reply_invalid',
  // kernel.request (ADR 0018)
  /** The caller's `AbortSignal` aborted the request. */
  'aborted',
  /** Nothing could answer the request: its topic has no host responder (`kernel.respond`), and no isolate that could answer is alive (none has a subscribe grant for the topic, or all of them are stopped or `failed`). */
  'no_responder',
  /** Retention removed the request before the bus delivered it to any subscriber. */
  'dropped',
  // Contracts (ADR 0003): fatal, never retried
  'contracts_failed',
  'contracts_invalid',
  'contracts_mismatch',
  'reserved_topic',
  // Seeding (M2b)
  'seed_async',
  'seed_pending',
] as const;

/**
 * An error code a `BusError` or `HostCallError` carries. By where it comes from:
 * - host calls: `timeout`, `no_surface`, `forbidden`, `not_found`, `unsupported`;
 * - routing: `cross_origin`, `routing_disabled`, `navigate_failed`;
 * - the broker: `unknown_topic`, `too_large`, `invalid`, `not_encodable`,
 *   `quota_exceeded`, `bus_unavailable`, `not_requestable`, `already_replied`,
 *   `reply_invalid`. `not_encodable` also comes from the call itself, on the
 *   host or in an isolate, when the value can't be copied to the bus worker;
 * - `kernel.request`: `aborted`, `no_responder`, `dropped`;
 * - the contracts, fatal and never retried: `contracts_failed`,
 *   `contracts_invalid`, `contracts_mismatch`, `reserved_topic`;
 * - seeding: `seed_async`, `seed_pending`;
 * - the version handshake: `protocol_mismatch`.
 */
export type ErrorCode = (typeof ERROR_CODES)[number];

const codes: ReadonlySet<string> = new Set(ERROR_CODES);

export function isErrorCode(x: unknown): x is ErrorCode {
  return typeof x === 'string' && codes.has(x);
}

/** A schema issue, as reported with `invalid`: what's wrong, and where in the value. */
export type Issue = { message: string; path: (string | number)[] };

export type CallError = { code: ErrorCode; message: string; issues?: Issue[] };

/** Reply to a host call or an acknowledged publish. */
export type CallResult = { ok: true; value: unknown } | { ok: false; error: CallError };

/**
 * A value as text. Code can throw anything, even a value that `String` throws
 * on, such as `Object.create(null)`: that one reads "a value with no text".
 * @internal
 */
export function textOf(value: unknown): string {
  try {
    return String(value);
  } catch {
    return 'a value with no text';
  }
}

/**
 * What was thrown, as an error message: an `Error`'s own, or the value as
 * text. Even asking whether it's an `Error` can throw, as it does for a
 * revoked `Proxy`: that one has no text either.
 * @internal
 */
export function messageOf(thrown: unknown): string {
  try {
    if (thrown instanceof Error) {
      // Assigned by the code that made it, so it can be anything as well.
      const message: unknown = thrown.message;
      return String(message);
    }
  } catch {}
  return textOf(thrown);
}

/**
 * {@link messageOf}, with the stack when it has one: for an `error` message.
 * @internal
 */
export function thrownError(thrown: unknown): { message: string; stack?: string } {
  const message = messageOf(thrown);
  try {
    if (thrown instanceof Error && typeof thrown.stack === 'string')
      return { message, stack: thrown.stack };
  } catch {}
  return { message };
}

/**
 * The answer to a bus call whose `postMessage` threw `err`, on the host or in
 * an isolate. What a getter throws can be anything, even a value with no text.
 * @internal
 */
export function notEncodable(err: unknown): CallResult {
  let message = "the value can't be copied to the bus worker";
  try {
    message += `: ${String(err)}`;
  } catch {}
  return { ok: false, error: { code: 'not_encodable', message } };
}

/** Payload of an `error` envelope from an isolate or the bus worker. */
export type ErrorPayload = { message: string; stack?: string; fatal: boolean; code?: ErrorCode };
