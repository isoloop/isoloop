/** Imports the contracts module a bus boots with, and checks it. */
import { isSystemTopic, type ErrorCode, type TopicConfig, messageOf } from '@isoloop/protocol';
import { isContracts, topicConfig, type Contracts } from '../contracts/topic';

/** A contracts load failure: deterministic, so the host doesn't retry it (ADR 0003, decision 7). */
export class BootError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** The code of a `BootError`; none for anything else, which can be whatever the module threw. */
export function bootCode(e: unknown): ErrorCode | undefined {
  try {
    return e instanceof BootError ? e.code : undefined;
  } catch {
    return undefined;
  }
}

const CONTRACT_CODES: ReadonlySet<string> = new Set(['contracts_invalid', 'reserved_topic']);

/** A `ContractsError` thrown while the module evaluated, from any copy of this package. */
function contractsCode(e: unknown): ErrorCode | undefined {
  let code: unknown;
  try {
    if (typeof e === 'object' && e !== null && 'code' in e) code = e.code;
  } catch {
    // A getter or a proxy: no error of ours.
  }
  return typeof code === 'string' && CONTRACT_CODES.has(code)
    ? (code as ErrorCode) // oxlint-disable-line typescript/no-unsafe-type-assertion -- checked against the set
    : undefined;
}

/** Topic configs as a canonical string, so key order doesn't matter. */
function canonical(cfg: TopicConfig): string {
  return JSON.stringify(cfg, (_key, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
    const keys = Object.keys(v);
    keys.sort();
    return Object.fromEntries(keys.map((k) => [k, Reflect.get(v, k)]));
  });
}

/** Names of topics that differ between the module and the host's list, or exist in only one. */
export function mismatchedTopics(module: Contracts, host: readonly TopicConfig[]): string[] {
  const ours = new Map(module.topics.map((t) => [t.name, canonical(topicConfig(t))]));
  const theirs = new Map(host.map((t) => [t.name, canonical(t)]));
  const names = new Set([...ours.keys(), ...theirs.keys()]);
  const differ = [...names].filter((n) => ours.get(n) !== theirs.get(n));
  differ.sort();
  return differ;
}

/** Imports the contracts module and checks it against the host's list (ADR 0003, decisions 4–7). */
export async function loadContracts(
  url: string,
  host: readonly TopicConfig[],
  importModule: (url: string) => Promise<unknown>,
): Promise<Contracts> {
  let mod: unknown;
  try {
    mod = await importModule(url);
  } catch (e) {
    const message = messageOf(e);
    const code = contractsCode(e);
    if (code) throw new BootError(code, message);
    throw new BootError('contracts_failed', `Could not import contracts from ${url}: ${message}`);
  }
  const list: unknown =
    typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : undefined;
  if (!isContracts(list)) {
    throw new BootError(
      'contracts_invalid',
      `${url} has no contracts() default export (ADR 0003, decision 4)`,
    );
  }
  const reserved = list.topics.filter((t) => isSystemTopic(t.name)).map((t) => t.name);
  if (reserved.length > 0) {
    throw new BootError(
      'reserved_topic',
      `isoloop.* topics belong to the kernel: ${reserved.join(', ')}`,
    );
  }
  const differ = mismatchedTopics(list, host);
  if (differ.length > 0) {
    throw new BootError(
      'contracts_mismatch',
      `The contracts at ${url} differ from the host's for: ${differ.join(', ')}`,
    );
  }
  return list;
}
