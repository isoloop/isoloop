import { encode } from '@isoloop/codec';
import { messageOf, textOf, type CallResult, type Issue } from '@isoloop/protocol';
import { toIssues } from '../contracts/standard-schema';
import { fail, type Validated } from './connection';

const threw = (text: string): CallResult =>
  fail('invalid', `schema threw: ${text}`, { issues: [{ message: text, path: [] }] });

/** The issues as plain data, whatever the schema put in them, so that the answer can be sent. */
const issuesOf = (issues: Parameters<typeof toIssues>[0]): Issue[] =>
  toIssues(issues).map(({ message, path }) => ({
    message: textOf(message),
    path: path.map((k) => (typeof k === 'number' ? k : textOf(k))),
  }));

/**
 * Turns a schema result into the value to store, or the error to send. A
 * persistent topic's value must also encode (ADR 0007, consequences). Never
 * throws: reading what a schema returned can run its code (a getter, a proxy).
 */
export function check(
  name: string,
  r: Validated | undefined,
  dev: boolean,
  persistent = false,
): CallResult {
  let value: unknown;
  try {
    if (!r || 'thrown' in r) return threw(r ? textOf(r.thrown) : 'no result');
    if (r.issues)
      return fail('invalid', `invalid value for ${name}`, { issues: issuesOf(r.issues) });
    value = r.value;
  } catch (e) {
    return threw(textOf(e));
  }
  try {
    if (persistent) encode(value);
    else if (dev) structuredClone(value);
  } catch (e) {
    return fail(
      'not_encodable',
      persistent ? `${name}: ${messageOf(e)}` : `schema output can't be cloned: ${textOf(e)}`,
    );
  }
  return { ok: true, value };
}
