import { backlogNow, now, type Member } from './members';
import type { Pools } from './pools';
import { BACKLOG_WINDOW_MS, PACK_STEADY_MS, STALE_MS, type Settings } from './settings';
import type { BalancerOf, ManifestLike, Placement } from './types';

/** A report's figure: a finite number, 0 or more. */
const valid = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && x >= 0;

/** What the app reads of a member's placement, and tells the balancer about it. */
export type Reports<M extends ManifestLike> = {
  placement: (m: Member<M>) => Placement;
  report: BalancerOf<M>['report'];
};

export function createReports<M extends ManifestLike>(
  { members, loadOf, reportedOf }: Pools<M>,
  { windowMs }: Settings,
): Reports<M> {
  const placement = (m: Member<M>): Placement => {
    const p: Placement = {
      id: m.manifest.id,
      pool: m.pool,
      state: m.state,
      loadPct: m.state === 'failed' ? undefined : loadOf(m),
    };
    const reported = m.state === 'failed' ? undefined : reportedOf(m, now());
    if (reported !== undefined) p.reportedPct = reported;
    if (m.atCap) p.atCap = true;
    const backlog = backlogNow(m, now());
    if (backlog !== undefined) p.backlog = backlog;
    if (m.behind) p.behind = true;
    return p;
  };

  const report: BalancerOf<M>['report'] = (id, { backlog, busyMs }) => {
    if (backlog === undefined && busyMs === undefined)
      throw new TypeError('balancer.report: give a backlog, a busyMs or both');
    if (backlog !== undefined && !valid(backlog))
      throw new TypeError('balancer.report: backlog must be a finite number, 0 or more');
    if (busyMs !== undefined && !valid(busyMs))
      throw new TypeError('balancer.report: busyMs must be a finite number, 0 or more');
    const m = members.get(id);
    if (!m || m.state === 'failed') return;
    const t = now();
    if (backlog !== undefined) {
      const sample = { at: t, value: backlog };
      m.backlog = sample;
      m.backlogs.push(sample);
      m.backlogHistory.push(sample);
      // Keep the latest sample at or before three windows ago, and everything
      // after: two rising windows back from any report in the last one.
      while ((m.backlogs[1]?.at ?? Infinity) <= t - 3 * BACKLOG_WINDOW_MS) m.backlogs.shift();
      while ((m.backlogHistory[1]?.at ?? Infinity) <= t - PACK_STEADY_MS) m.backlogHistory.shift();
    }
    if (busyMs !== undefined) {
      // A total that went down: the app started counting again.
      if ((m.busyReports.at(-1)?.total ?? 0) > busyMs) m.busyReports = [];
      m.busyReports.push({ at: t, total: busyMs });
      // Keep the latest report at or before a window and the stale time ago, and everything after.
      const cut = t - windowMs - STALE_MS;
      while ((m.busyReports[1]?.at ?? Infinity) <= cut) m.busyReports.shift();
    }
  };

  return { placement, report };
}
