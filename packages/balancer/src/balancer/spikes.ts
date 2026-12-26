import type { Bisect } from './bisect';
import { isQuarantine, movable, now, trim, type Emit } from './members';
import type { Others } from './others';
import type { Moves } from './moves';
import type { Pools } from './pools';
import { ATTRIBUTED_PCT, type Settings } from './settings';
import type { BeatLike, ManifestLike, SpikeEvent } from './types';

/**
 * A pool's beat reaches the balancer as one `isolate:beat` per member, all
 * from the same worker message: events this close together are one beat.
 * Beats are 100 ms apart by default.
 */
const BEAT_GAP_MS = 10;

/** A second spike from the same member (or unexplained one in the same pool) within this quarantines (M3i). */
const SPIKE_REPEAT_MS = 60_000;

/** What reading the beats needs from the balancer. */
export type SpikesOptions<M extends ManifestLike> = {
  pools: Pools<M>;
  moves: Moves<M>;
  bisect: Bisect;
  others: Others;
  settings: Settings;
  emit: Emit;
  disposed: () => boolean;
};

/** Records every beat, and acts on the ones that spike. */
export type Spikes = {
  onBeat: (e: BeatLike) => void;
  /** Drops a judgement still to come. */
  stop: () => void;
};

export function createSpikes<M extends ManifestLike>(opts: SpikesOptions<M>): Spikes {
  const { bisect, others, emit, disposed } = opts;
  const { members, pool, membersOf } = opts.pools;
  const { revive, quarantine } = opts.moves;
  const { windowMs, spikeLag } = opts.settings;

  /** Pools whose latest beat spiked, judged once all its members' events are in. */
  const spiked = new Set<string>();
  let judging: ReturnType<typeof setTimeout> | undefined;

  /**
   * Every heartbeat, as the kernel reports it (`isolate:beat`). A pool's
   * beat comes as one event per member; its lag is recorded once, and a
   * spike is judged once all of them are in.
   */
  const onBeat = (e: BeatLike): void => {
    if (disposed()) return;
    const m = members.get(e.id);
    if (!m) {
      others.beat(e);
      return;
    }
    if (m.state === 'moving' || e.pool !== m.pool) return;
    if (m.state === 'failed') revive(m);
    if (m.arrival) {
      const { from, to, reason, at } = m.arrival;
      delete m.arrival;
      emit('arrived', { id: e.id, from, to, reason, costMs: e.at - at });
    }
    if (m.lastBeatAt !== undefined) {
      m.beats.push({ at: e.at, busy: e.busyMs ?? 0, dur: e.at - m.lastBeatAt });
      trim(m.beats, windowMs, e.at);
    }
    m.lastBeatAt = e.at;
    const p = pool(m.pool);
    if (p.beatAt === undefined || e.at - p.beatAt > BEAT_GAP_MS) {
      p.beatAt = e.at;
      p.beat = [];
      p.lags.push({ at: e.at, lagMs: e.lagMs });
      const cut = e.at - windowMs;
      while ((p.lags[0]?.at ?? Infinity) <= cut) p.lags.shift();
      if (e.lagMs > spikeLag) {
        spiked.add(m.pool);
        // After the rest of this worker message's events, which run in the same task.
        judging ??= setTimeout(judge, 0);
      }
    }
    p.beat.push(m);
  };

  const spike = (e: SpikeEvent): void => emit('spike', e);

  /**
   * A spike (Q6′, M3i): put on the member that was busiest in that beat. A
   * first one is only noted; a second within `SPIKE_REPEAT_MS` sends it to
   * quarantine. One long task is often the data, not the isolate (a file that
   * blocks whichever member gets it), and by the time its beat arrives it's
   * over: moving the member then protects nobody.
   */
  const judge = (): void => {
    judging = undefined;
    if (disposed()) return;
    const t = now();
    for (const name of spiked) {
      const p = pool(name);
      const lagMs = p.lags.at(-1)?.lagMs ?? 0;
      const beat = p.beat.filter(
        (m) => members.get(m.manifest.id) === m && m.pool === name && m.state !== 'moving',
      );
      const dur = Math.max(0, ...beat.map((m) => m.beats.at(-1)?.dur ?? 0));
      const busy = beat.reduce((sum, m) => sum + (m.beats.at(-1)?.busy ?? 0), 0);
      if (dur > 0 && (busy / dur) * 100 < ATTRIBUTED_PCT) {
        // Unexplained: the pool's second within the window (or any while a
        // bisect is narrowing this pool down) bisects.
        const narrowing = beat.some((m) => bisect.suspects(m.manifest.id));
        if (narrowing || t - p.spikeNotedAt < SPIKE_REPEAT_MS) {
          p.spikeNotedAt = -Infinity;
          bisect.search(name, 'spike');
        } else p.spikeNotedAt = t;
        continue;
      }
      const culprit = beat
        .filter((m) => m.beats.length > 0)
        .toSorted((a, b) => (b.beats.at(-1)?.busy ?? 0) - (a.beats.at(-1)?.busy ?? 0))[0];
      if (!culprit) continue;
      const id = culprit.manifest.id;
      const repeat = t - culprit.spikeNotedAt < SPIKE_REPEAT_MS;
      if (isQuarantine(name) && culprit.offences > 0) {
        // An offender in quarantine: its quiet window starts again.
        culprit.lastSpikeAt = t;
        spike({ id, pool: name, lagMs, action: 'quarantined' });
        continue;
      }
      // Alone in its pool and never quarantined: it hurts nobody else, and
      // nothing joins its pool while it spikes (`recentlySpiked`).
      const harmless = !isQuarantine(name) && membersOf(name).length < 2 && culprit.offences === 0;
      if (!repeat || !movable(culprit) || harmless) {
        culprit.spikeNotedAt = t;
        spike({ id, pool: name, lagMs, action: 'noted' });
        continue;
      }
      culprit.spikeNotedAt = -Infinity;
      // In quarantine only to be measured, it becomes an offender there.
      quarantine(culprit, 'spike', true);
      spike({ id, pool: name, lagMs, action: 'quarantined' });
    }
    spiked.clear();
  };

  return {
    onBeat,
    stop() {
      if (judging !== undefined) clearTimeout(judging);
    },
  };
}
