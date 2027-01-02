import { encode } from '@isoloop/codec';
import { messageOf, textOf, type CallResult } from '@isoloop/protocol';
import { fail, type Validated } from './connection';

/** The answer when a schema's output can't be copied. */
export const notCloned = (err: unknown): CallResult =>
  fail('not_encodable', `schema output can't be cloned: ${textOf(err)}`);

/**
 * Turns a schema result into the value to store, or the error to send. A
 * persistent topic's value must also encode (ADR 0007, consequences).
 */
export function check(
  name: string,
  r: Validated | undefined,
  dev: boolean,
  persistent = false,
): CallResult {
  if (!r || 'thrown' in r) {
    const thrown = r ? textOf(r.thrown) : 'no result';
    return fail('invalid', `schema threw: ${thrown}`, {
      issues: [{ message: thrown, path: [] }],
    });
  }
  if ('issues' in r) return fail('invalid', `invalid value for ${name}`, { issues: r.issues });
  const { value } = r;
  try {
    if (persistent) encode(value);
    else if (dev) structuredClone(value);
  } catch (e) {
    // Reading the value can throw as well (a getter, a proxy).
    return persistent ? fail('not_encodable', `${name}: ${messageOf(e)}`) : notCloned(e);
  }
  return { ok: true, value };
}
