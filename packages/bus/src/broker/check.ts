import { CodecError, encode } from '@isoloop/codec';
import { textOf, type CallResult } from '@isoloop/protocol';
import { toIssues } from '../contracts/standard-schema';
import { fail, type Validated } from './connection';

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
  if (r.issues) return fail('invalid', `invalid value for ${name}`, { issues: toIssues(r.issues) });
  if (persistent) {
    try {
      encode(r.value);
    } catch (e) {
      // The codec refused it, or reading the value threw (a getter, a proxy).
      const why = e instanceof CodecError ? e.message : textOf(e);
      return fail('not_encodable', `${name}: ${why}`);
    }
  } else if (dev) {
    try {
      structuredClone(r.value);
    } catch (e) {
      return fail('not_encodable', `schema output can't be cloned: ${textOf(e)}`);
    }
  }
  return { ok: true, value: r.value };
}
