/* Pure: listed in packages/host/tsconfig.pure.json.
 * Which kernel config and which manifests are accepted, and the supervisor's
 * settings with their defaults. Each rule returns the first problem it finds;
 * `createKernel` and `spawn` throw it. A check that needs the browser, or
 * whose file isn't pure, is handed in.
 */
import { deliveryProblem, type DeliveryConfig, type Grants } from '@isoloop/protocol';
import { DEFAULT_SUPERVISOR_CONFIG, type SupervisorConfig } from '../supervisor/machine';
import { DEFAULT_BACKOFF } from '../supervisor/timers';
import type { IsolateManifest, KernelConfig, KernelErrorCode } from './kernel-types';
import type { SrcKind } from './sources';

/** What a `KernelError` is made from. */
export type Problem = { code: KernelErrorCode; message: string };

/** Pool names `@isoloop/balancer` owns (ADR 0017); only a `claimPools` spawn may use them. */
export const RESERVED_POOL_PREFIX = 'balancer-';

/** What an isolate may do whose manifest has no `grants`. */
export const DEFAULT_GRANTS: Grants = { publish: [], subscribe: [] };

const problem = (code: KernelErrorCode, message: string): Problem => ({ code, message });

/** The config's first problem, apart from `components` and `agents`, which `createKernel` checks itself. */
export function configProblem(
  config: KernelConfig,
  checks: {
    commitInterval: (ms: unknown) => string | undefined;
    sources: (sources: unknown) => string | undefined;
  },
): Problem | undefined {
  const { bus, sources } = config;
  if ((config.contracts === undefined) !== (config.workers.bus === undefined))
    return problem(
      'invalid_config',
      '`contracts` and `workers.bus` go together: the bus worker needs both',
    );
  const message =
    (bus?.commitIntervalMs === undefined
      ? undefined
      : checks.commitInterval(bus.commitIntervalMs)) ??
    (bus?.delivery === undefined ? undefined : deliveryProblem(bus.delivery)) ??
    (sources === undefined ? undefined : checks.sources(sources));
  if (message !== undefined) return problem('invalid_config', message);
  const ms = config.supervisor?.healthyAfterMs;
  if (ms !== undefined && !(typeof ms === 'number' && Number.isInteger(ms) && ms > 0))
    return problem(
      'invalid_config',
      `supervisor.healthyAfterMs must be a positive integer, got ${String(ms)}`,
    );
  return undefined;
}

/** A copy for the bus workers: each is sent the settings that were checked, whatever the page's object becomes. */
export const deliveryOf = ({ windowMs, max }: DeliveryConfig): DeliveryConfig => ({
  ...(windowMs === undefined ? {} : { windowMs }),
  ...(max === undefined ? {} : { max }),
});

/** The supervisor's settings, for the isolates and the bus worker, with the defaults for what's left out. */
export function supervisorConfig({ supervisor, heartbeat }: KernelConfig): SupervisorConfig {
  const def = DEFAULT_SUPERVISOR_CONFIG;
  return {
    ...def,
    strategy: supervisor?.strategy ?? def.strategy,
    maxRestarts: supervisor?.maxRestarts ?? def.maxRestarts,
    withinMs: supervisor?.withinMs ?? def.withinMs,
    healthyAfterMs: supervisor?.healthyAfterMs ?? def.healthyAfterMs,
    backoff: { ...DEFAULT_BACKOFF, ...supervisor?.backoff },
    blockedAfterMs: heartbeat?.blockedAfterMs ?? def.blockedAfterMs,
    killAfterMs: heartbeat?.killAfterMs ?? def.killAfterMs,
    readyTimeoutMs: heartbeat?.readyTimeoutMs ?? def.readyTimeoutMs,
  };
}

function suspendOk(s: IsolateManifest['suspend']): boolean {
  if (s === undefined || s === 'never' || s === 'when-idle') return true;
  const ms: unknown = typeof s === 'object' && s !== null ? s.whenIdle?.afterMs : undefined;
  return typeof ms === 'number' && ms > 0;
}

/** A manifest's first problem, before the kernel looks at its bus and its other isolates. */
export function manifestProblem(
  m: IsolateManifest,
  o: {
    /** For the length of a `claimPools` spawn: it may use reserved pools. */
    reservedOk: boolean;
    /** Ids that start with this belong to the kernel. */
    reservedIds: string;
    /** How the kernel's sources read a `src`. */
    kindOf: (src: string) => SrcKind;
  },
): Problem | undefined {
  if (typeof m.id !== 'string' || m.id === '' || typeof m.src !== 'string' || m.src === '')
    return problem('invalid_manifest', 'A manifest needs a non-empty `id` and `src`');
  const kind = o.kindOf(m.src);
  if (kind.kind === 'unknown')
    return problem(
      'invalid_manifest',
      `"${m.id}": \`src\` names the scheme "${kind.scheme}", which isn't in KernelConfig.sources and isn't a URL scheme`,
    );
  if (m.id.startsWith(o.reservedIds))
    return problem(
      'invalid_manifest',
      `"${m.id}": ids starting with ${o.reservedIds} belong to the kernel`,
    );
  if (m.pool !== undefined) {
    if (typeof m.pool !== 'string' || m.pool === '')
      return problem('invalid_manifest', `"${m.id}": \`pool\` must be a non-empty string`);
    if (!o.reservedOk && m.pool.startsWith(RESERVED_POOL_PREFIX))
      return problem(
        'reserved_pool',
        `"${m.id}": pool names starting ${RESERVED_POOL_PREFIX} belong to @isoloop/balancer`,
      );
    if (m.grants?.inspect === true)
      return problem(
        'invalid_config',
        `"${m.id}": an isolate holding \`inspect\` can't be pooled: a pool merges its members' grants (ADR 0020, decision 6)`,
      );
  }
  if (!suspendOk(m.suspend))
    return problem('invalid_manifest', `"${m.id}": unknown \`suspend\` value`);
  return undefined;
}
