/*
 * The members of a pool's hub (ADR 0023, points 37 to 43): grouping, the
 * deadline, the leave grace, and what goes to each member. The behaviour of
 * one implicit member is W1's, covered by the runtime's and the host's watch
 * tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusError } from '../errors/bus-error';
import type { CallResult } from '../errors/errors';
import type { BusToIsolate, IsolateToBus, WatchKey } from '../messages/bus';
import type { WatchMember, WatchMemberHooks } from './watch-topic';
import { createWatches, LEAVE_GRACE_MS, MEMBER_DEADLINE_MS } from './watches';

const INTERVAL = 50;
const OK: CallResult = { ok: true, value: undefined };

type Setup = {
  members?: WatchMemberHooks;
};

function setup(s: Setup = {}) {
  const sent: IsolateToBus[] = [];
  const errors: { err: unknown; member: WatchMember | undefined }[] = [];
  const delivered: (WatchMember | undefined)[] = [];
  const flushes: ('now' | 'soon')[] = [];
  const watches = createWatches({
    send: (m) => sent.push(m),
    call: (m) => {
      sent.push(m);
      return Promise.resolve(OK);
    },
    now: () => performance.now(),
    onError: (err, member) => errors.push({ err, member }),
    intervalMs: INTERVAL,
    flushNow: () => flushes.push('now'),
    flushSoon: () => flushes.push('soon'),
    delivered: (member) => delivered.push(member),
    ...(s.members ? { members: s.members } : {}),
  });
  const watchMsgs = () => sent.filter((m) => m.t === 'watch');
  return { watches, sent, errors, delivered, flushes, watchMsgs };
}

/** A view of topic `t` with these values, each at version `vseq`. */
const view = (
  vseq: number,
  values: Record<string, unknown>,
): Extract<BusToIsolate, { t: 'view' }> => ({
  v: 1,
  t: 'view',
  p: {
    topic: 't',
    vseq,
    values: Object.entries(values).map(([key, value]) => ({ key, version: vseq, value })),
  },
});

/** A controllable promise: an `onView` that settles when told. */
function gate(): { p: Promise<void>; open: () => void } {
  const g: { p?: Promise<void>; open?: () => void } = {};
  g.p = new Promise<void>((resolve) => {
    g.open = resolve;
  });
  return { p: g.p, open: () => g.open?.() };
}

type Call = { member: string; changed: Set<WatchKey>; view: Record<string, unknown> };

/** An `onView` that records its calls; `slow` makes it wait for `gates`. */
function recorder(member: string, calls: Call[], gates?: { p: Promise<void> }[]) {
  return (v: ReadonlyMap<WatchKey, unknown>, changed: ReadonlySet<WatchKey>) => {
    calls.push({
      member,
      changed: new Set(changed),
      view: Object.fromEntries([...v].map(([k, x]) => [String(k), x])),
    });
    return gates?.shift()?.p;
  };
}

/** The last call a member got. */
function lastOf(calls: Call[], member: string): Call | undefined {
  let last: Call | undefined;
  for (const c of calls) if (c.member === member) last = c;
  return last;
}

describe('createWatches with pool members', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs one bus watch on the union of the members keys, each member getting its own', async () => {
    const { watches, watchMsgs } = setup();
    const calls: Call[] = [];
    watches.watch('t', recorder('A', calls), { keys: ['a'] }, 'A');
    watches.watch('t', recorder('B', calls), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    expect(watchMsgs()).toHaveLength(1);
    expect(watchMsgs()[0]?.p).toMatchObject({ topic: 't', keys: ['a', 'b'] });
    watches.receive(view(1, { a: 1, b: 2 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([
      { member: 'A', changed: new Set(['a']), view: { a: 1 } },
      { member: 'B', changed: new Set(['b']), view: { b: 2 } },
    ]);
  });

  it('settles a view after the deadline without a slow member, then hands it every change at once', async () => {
    const { watches, flushes } = setup();
    const calls: Call[] = [];
    const slow = gate();
    watches.watch('t', recorder('A', calls, [slow]), { keys: ['a', 'b'] }, 'A');
    watches.watch('t', recorder('B', calls), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    // A's first view (the snapshot) doesn't settle.
    watches.receive(view(1, { a: 1, b: 1 }));
    await vi.advanceTimersByTimeAsync(MEMBER_DEADLINE_MS - 1);
    expect(flushes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(flushes).toHaveLength(1);
    // A is skipped while busy; B carries on. The view only A reads waits for
    // A, at most the deadline.
    watches.receive(view(2, { a: 2 }));
    watches.receive(view(3, { b: 3 }));
    await vi.advanceTimersByTimeAsync(MEMBER_DEADLINE_MS);
    expect(calls.filter((c) => c.member === 'B').map((c) => c.view)).toEqual([{ b: 1 }, { b: 3 }]);
    expect(calls.filter((c) => c.member === 'A')).toHaveLength(1);
    // Done: one view with both keys that changed meanwhile, at their newest.
    slow.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(lastOf(calls, 'A')).toEqual({
      member: 'A',
      changed: new Set(['a', 'b']),
      view: { a: 2, b: 3 },
    });
  });

  it('keeps the other members going when one never settles', async () => {
    const { watches, flushes } = setup();
    const calls: Call[] = [];
    watches.watch('t', recorder('A', calls, [gate()]), undefined, 'A');
    watches.watch('t', recorder('B', calls), undefined, 'B');
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 1; i <= 5; i++) {
      watches.receive(view(i, { k: i }));
      // oxlint-disable-next-line no-await-in-loop -- one view at a time
      await vi.advanceTimersByTimeAsync(MEMBER_DEADLINE_MS);
    }
    expect(calls.filter((c) => c.member === 'B').map((c) => c.view)).toEqual([
      { k: 1 },
      { k: 2 },
      { k: 3 },
      { k: 4 },
      { k: 5 },
    ]);
    expect(flushes).toHaveLength(5);
  });

  it('waits for the first busy member when every member a view is for is busy, at most the deadline', async () => {
    const { watches, flushes } = setup();
    const calls: Call[] = [];
    const slow = gate();
    watches.watch('t', recorder('A', calls, [slow, gate()]), { keys: ['a'] }, 'A');
    watches.watch('t', recorder('B', calls), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { a: 1, b: 1 }));
    await vi.advanceTimersByTimeAsync(MEMBER_DEADLINE_MS);
    expect(flushes).toHaveLength(1);
    // Only A reads `a`, and A is busy: the view waits for it...
    watches.receive(view(2, { a: 2 }));
    await vi.advanceTimersByTimeAsync(MEMBER_DEADLINE_MS / 2);
    expect(flushes).toHaveLength(1);
    // ...and settles as soon as A is done, A getting the change.
    slow.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(flushes).toHaveLength(2);
    expect(lastOf(calls, 'A')?.view).toEqual({ a: 2 });
    // A is busy again and never settles: the next view waits only the deadline.
    watches.receive(view(3, { a: 3 }));
    await vi.advanceTimersByTimeAsync(MEMBER_DEADLINE_MS - 1);
    expect(flushes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(flushes).toHaveLength(3);
  });

  it('keeps a leaving member keys in the union for the grace, and settles views nobody reads with the next commits', async () => {
    const left: [WatchMember, string][] = [];
    const { watches, watchMsgs, flushes } = setup({
      members: { leave: (m, t) => left.push([m, t]) },
    });
    const calls: Call[] = [];
    watches.watch('t', recorder('A', calls), { keys: ['a'] }, 'A');
    const unwatchB = watches.watch('t', recorder('B', calls), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { a: 1, b: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    unwatchB();
    await vi.advanceTimersByTimeAsync(0);
    expect(left).toEqual([['B', 't']]);
    expect(watchMsgs()).toHaveLength(1);
    // A burst on `b` only: nobody reads it, so `seen` waits for the next commits.
    flushes.length = 0;
    watches.receive(view(2, { b: 2 }));
    await vi.advanceTimersByTimeAsync(1);
    watches.receive(view(3, { b: 3 }));
    await vi.advanceTimersByTimeAsync(1);
    expect(flushes).toEqual(['soon', 'soon']);
    // After the grace the union shrinks.
    await vi.advanceTimersByTimeAsync(LEAVE_GRACE_MS);
    expect(watchMsgs()).toHaveLength(2);
    expect(watchMsgs()[1]?.p).toMatchObject({ keys: ['a'] });
  });

  it('counts a delivery only for the members a view called, and reports errors to their member', async () => {
    const { watches, delivered, errors } = setup();
    const boom = new Error('boom');
    watches.watch(
      't',
      () => {
        throw boom;
      },
      { keys: ['a'] },
      'A',
    );
    watches.watch('t', () => {}, { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { a: 1, b: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    delivered.length = 0;
    errors.length = 0;
    watches.receive(view(2, { a: 2 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(delivered).toEqual(['A']);
    expect(errors).toEqual([{ err: boom, member: 'A' }]);
  });

  it('bills the shared work to the members it concerns and runs each onView in its member frame', async () => {
    const reports: WatchMember[][] = [];
    const frames: WatchMember[] = [];
    let inFrame: WatchMember | undefined;
    const { watches } = setup({
      members: {
        report: (m) => reports.push([...m]),
        run: (member, fn) => {
          frames.push(member);
          inFrame = member;
          try {
            return fn();
          } finally {
            inFrame = undefined;
          }
        },
      },
    });
    const seenIn: (WatchMember | undefined)[] = [];
    watches.watch('t', () => void seenIn.push(inFrame), { keys: ['a'] }, 'A');
    watches.watch('t', () => void seenIn.push(inFrame), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { a: 1, b: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    reports.length = 0;
    seenIn.length = 0;
    watches.receive(view(2, { b: 2 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(reports).toEqual([['B']]);
    expect(seenIn).toEqual(['B']);
    expect(frames).toContain('A');
  });

  it('serves a member only once its join is accepted, and reports a refused join to it', async () => {
    const answers: CallResult[] = [
      OK,
      { ok: false, error: { code: 'forbidden', message: 'no grant' } },
    ];
    const joins: [WatchMember, string, WatchKey[] | undefined][] = [];
    const { watches, errors, watchMsgs } = setup({
      members: {
        join: (m, t, keys) => {
          joins.push([m, t, keys]);
          return Promise.resolve(answers.shift() ?? OK);
        },
      },
    });
    const calls: Call[] = [];
    watches.watch('t', recorder('A', calls), { keys: ['a'] }, 'A');
    watches.watch('t', recorder('B', calls), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    expect(joins).toEqual([
      ['A', 't', ['a']],
      ['B', 't', ['b']],
    ]);
    // B was refused: it isn't in the union, and its error is its own.
    expect(watchMsgs()).toHaveLength(1);
    expect(watchMsgs()[0]?.p).toMatchObject({ keys: ['a'] });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.member).toBe('B');
    expect(errors[0]?.err).toBeInstanceOf(BusError);
    watches.receive(view(1, { a: 1, b: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.member)).toEqual(['A']);
    // A second watch of A's within its joined keys needs no new join.
    watches.watch('t', recorder('A2', calls), { keys: ['a'] }, 'A');
    await vi.advanceTimersByTimeAsync(0);
    expect(joins).toHaveLength(2);
  });

  it('keeps a member whose join is still pending when another member’s join is refused first', async () => {
    const accepted = gate();
    const { watches, errors, watchMsgs } = setup({
      members: {
        join: (m) =>
          m === 'X'
            ? Promise.resolve<CallResult>({
                ok: false,
                error: { code: 'forbidden', message: 'no grant' },
              })
            : accepted.p.then(() => OK),
      },
    });
    const calls: Call[] = [];
    watches.watch('t', recorder('X', calls), undefined, 'X');
    watches.watch('t', recorder('A', calls), undefined, 'A');
    // X's refusal comes back while A's join is still on its way.
    await vi.advanceTimersByTimeAsync(0);
    expect(errors.map((e) => e.member)).toEqual(['X']);
    accepted.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(watchMsgs()).toHaveLength(1);
    watches.receive(view(1, { k: 4 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.member)).toEqual(['A']);
  });

  it('ends a member whose join is still pending: a late acceptance serves nothing and sends leave', async () => {
    const ok = gate();
    const left: WatchMember[] = [];
    const { watches, watchMsgs } = setup({
      members: {
        join: () => ok.p.then(() => OK),
        leave: (m) => left.push(m),
      },
    });
    const calls: Call[] = [];
    watches.watch('t', recorder('C', calls), undefined, 'C');
    await vi.advanceTimersByTimeAsync(0);
    watches.endMember('C', { leave: true });
    ok.open();
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { k: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([]);
    expect(watchMsgs()).toHaveLength(0);
    // The bus accepted a join with nothing behind it: it's taken back.
    expect(left).toEqual(['C']);
    expect(watches.watching('C')).toBe(false);
  });

  it('ends a suspended member whose join is still pending: no leave, and nothing served', async () => {
    const ok = gate();
    const left: WatchMember[] = [];
    const { watches } = setup({
      members: {
        join: () => ok.p.then(() => OK),
        leave: (m) => left.push(m),
      },
    });
    const calls: Call[] = [];
    watches.watch('t', recorder('C', calls), undefined, 'C');
    await vi.advanceTimersByTimeAsync(0);
    watches.endMember('C', { leave: false });
    ok.open();
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { k: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([]);
    expect(left).toEqual([]);
  });

  it('ends a member: a view waiting for it settles at once, and only a stop sends leave', async () => {
    const left: WatchMember[] = [];
    const { watches, flushes } = setup({ members: { leave: (m) => left.push(m) } });
    const calls: Call[] = [];
    watches.watch('t', recorder('A', calls, [gate()]), { keys: ['a'] }, 'A');
    watches.watch('t', recorder('B', calls), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { a: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(flushes).toHaveLength(0);
    // Suspended: no `leave`, and the view no longer waits for it.
    watches.endMember('A', { leave: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(flushes).toHaveLength(1);
    expect(left).toEqual([]);
    watches.endMember('B', { leave: true });
    expect(left).toEqual(['B']);
  });

  it('leaves an own worker as in W1: one implicit member waited for in full, with no deadline', async () => {
    const { watches, flushes, delivered } = setup();
    const slow = gate();
    watches.watch('t', () => slow.p);
    await vi.advanceTimersByTimeAsync(0);
    watches.receive(view(1, { a: 1 }));
    await vi.advanceTimersByTimeAsync(10 * MEMBER_DEADLINE_MS);
    expect(flushes).toHaveLength(0);
    expect(delivered).toEqual([undefined]);
    slow.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(flushes).toHaveLength(1);
  });
});

/**
 * A book on a clock the test sets. A burst's `seen` goes out at once, as a
 * connection's would; `sendSeen` stands for the timer of any other.
 */
function clocked(s: Setup & { intervalMs?: number } = {}) {
  let clock = 0;
  const flushes: ('now' | 'soon')[] = [];
  /** Every `seen` that went out, in order. */
  const seens: { topic: string; vseq: number }[] = [];
  const watches = createWatches({
    send: () => {},
    call: () => Promise.resolve(OK),
    now: () => clock,
    onError: () => {},
    intervalMs: s.intervalMs ?? INTERVAL,
    flushNow: () => {
      flushes.push('now');
      seens.push(...watches.takeSeen());
    },
    flushSoon: () => flushes.push('soon'),
    delivered: () => {},
    ...(s.members ? { members: s.members } : {}),
  });
  /** A view arrives at `t` ms and its `onView` runs. */
  const at = async (t: number, msg: Extract<BusToIsolate, { t: 'view' }>): Promise<void> => {
    clock = t;
    watches.receive(msg);
    await vi.advanceTimersByTimeAsync(0);
  };
  /** The pending `seen` goes out at `t` ms. */
  const sendSeen = (t: number): void => {
    clock = t;
    seens.push(...watches.takeSeen());
  };
  return { watches, flushes, seens, at, sendSeen };
}

/** A second local watch, on `b`: the union grows, so a new `watch` goes out. */
async function rewatched(c: ReturnType<typeof clocked>): Promise<void> {
  c.watches.watch('t', () => {}, { keys: ['b'] });
  await vi.advanceTimersByTimeAsync(0);
}

describe('createWatches: the burst rule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a burst going when its second view comes one interval late', async () => {
    const { watches, flushes, at, sendSeen } = clocked();
    watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    await at(0, view(1, { a: 1 }));
    sendSeen(INTERVAL);
    // A quiet spell, then records start: the first view is no burst.
    await at(1000, view(2, { a: 2 }));
    sendSeen(1000 + INTERVAL);
    // The bus had the next view waiting for that `seen`: it comes 2 ms after
    // it, but more than one interval after the view before.
    await at(1000 + INTERVAL + 2, view(3, { a: 3 }));
    await at(1000 + INTERVAL + 4, view(4, { a: 4 }));
    expect(flushes).toEqual(['soon', 'soon', 'now', 'now']);
  });

  it('is no burst when the view comes more than one frame after the seen', async () => {
    const { watches, flushes, at, sendSeen } = clocked();
    watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    await at(0, view(1, { a: 1 }));
    sendSeen(INTERVAL);
    await at(INTERVAL + 17, view(2, { a: 2 }));
    sendSeen(2 * INTERVAL + 17);
    await at(2 * INTERVAL + 17 + 15, view(3, { a: 3 }));
    expect(flushes).toEqual(['soon', 'soon', 'now']);
  });

  // The edge is strict: less than 16 ms after the `seen` is a burst, 16 ms is not.
  it.each([
    [15, 'now'],
    [15.9, 'now'],
    [16, 'soon'],
  ] as const)('a view %s ms after the seen gets its seen %s', async (after, flush) => {
    const { watches, flushes, at, sendSeen } = clocked();
    watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    await at(0, view(1, { a: 1 }));
    sendSeen(INTERVAL);
    // More than one interval after the view before, so only the frame decides.
    await at(INTERVAL + after, view(2, { a: 2 }));
    expect(flushes).toEqual(['soon', flush]);
  });

  it("forgets the last seen on reattach: the new port's first view is no burst", async () => {
    const { watches, flushes, at, sendSeen } = clocked();
    watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    await at(0, view(1, { a: 1 }));
    sendSeen(INTERVAL);
    watches.reattach();
    await vi.advanceTimersByTimeAsync(0);
    // 2 ms after the old port's `seen`: a burst had it gone out on this port.
    await at(INTERVAL + 2, view(1, { a: 2 }));
    expect(flushes).toEqual(['soon', 'soon']);
  });

  it("forgets the last view on reattach: the new port's first view within one interval of it is no burst", async () => {
    const { watches, flushes, at } = clocked();
    watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    await at(0, view(1, { a: 1 }));
    // No `seen` went out: only the last view's time could make the next a burst.
    watches.reattach();
    await vi.advanceTimersByTimeAsync(0);
    await at(INTERVAL / 2, view(1, { a: 2 }));
    expect(flushes).toEqual(['soon', 'soon']);
  });

  it('keeps the burst clocks across a rewatch: its first view less than a frame after the seen is a burst', async () => {
    const c = clocked();
    c.watches.watch('t', () => {}, { keys: ['a'] });
    await vi.advanceTimersByTimeAsync(0);
    await c.at(0, view(1, { a: 1 }));
    c.sendSeen(INTERVAL);
    await rewatched(c);
    // More than one interval after the last view, 2 ms after the `seen`.
    await c.at(INTERVAL + 2, view(1, { a: 1, b: 1 }));
    expect(c.flushes).toEqual(['soon', 'now']);
  });

  it("is no burst when a rewatch's first view comes more than one frame after the seen", async () => {
    const c = clocked();
    c.watches.watch('t', () => {}, { keys: ['a'] });
    await vi.advanceTimersByTimeAsync(0);
    await c.at(0, view(1, { a: 1 }));
    c.sendSeen(INTERVAL);
    await rewatched(c);
    await c.at(INTERVAL + 17, view(1, { a: 1, b: 1 }));
    expect(c.flushes).toEqual(['soon', 'soon']);
  });

  it("counts a rewatch's first view within one interval of the replaced watch's last view as a burst, confirming the new watch", async () => {
    const c = clocked();
    c.watches.watch('t', () => {}, { keys: ['a'] });
    await vi.advanceTimersByTimeAsync(0);
    await c.at(0, view(1, { a: 1 }));
    c.sendSeen(INTERVAL);
    // Not a burst: its `seen` (vseq 2) waits for the commits.
    await c.at(2 * INTERVAL, view(2, { a: 2 }));
    await rewatched(c);
    // 20 ms after the last view, 50 ms after the `seen`.
    await c.at(2 * INTERVAL + 20, view(1, { a: 2, b: 1 }));
    expect(c.flushes).toEqual(['soon', 'soon', 'now']);
    // The replaced watch's vseq 2 was dropped; the `seen` confirms the new watch's view 1.
    expect(c.seens).toEqual([
      { topic: 't', vseq: 1 },
      { topic: 't', vseq: 1 },
    ]);
  });

  it('caps the frame at the commit interval', async () => {
    const { watches, flushes, at, sendSeen } = clocked({ intervalMs: 10 });
    watches.watch('t', () => {});
    await vi.advanceTimersByTimeAsync(0);
    await at(0, view(1, { a: 1 }));
    sendSeen(10);
    // 12 ms after the seen: less than a frame, but not less than the 10 ms interval.
    await at(22, view(2, { a: 2 }));
    sendSeen(32);
    await at(41, view(3, { a: 3 }));
    expect(flushes).toEqual(['soon', 'soon', 'now']);
  });

  it('still settles a view nobody reads with the next commits, however soon after the seen', async () => {
    const { watches, flushes, at, sendSeen } = clocked({ members: { leave: () => {} } });
    const calls: Call[] = [];
    watches.watch('t', recorder('A', calls), { keys: ['a'] }, 'A');
    const unwatchB = watches.watch('t', recorder('B', calls), { keys: ['b'] }, 'B');
    await vi.advanceTimersByTimeAsync(0);
    await at(0, view(1, { a: 1, b: 1 }));
    unwatchB();
    await vi.advanceTimersByTimeAsync(0);
    sendSeen(INTERVAL);
    // Only `b`, which no member reads now: it waits for the commits.
    await at(INTERVAL + 2, view(2, { b: 2 }));
    sendSeen(2 * INTERVAL + 2);
    // The same timing on a key a member reads is a burst.
    await at(2 * INTERVAL + 4, view(3, { a: 3 }));
    expect(flushes).toEqual(['soon', 'soon', 'now']);
  });
});
