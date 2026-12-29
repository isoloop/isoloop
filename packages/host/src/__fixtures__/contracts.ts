// A contracts module for host tests, built by hand: host may not import
// @isoloop/bus, and the bus worker only checks the `contracts()` brand.
type Schema<T> = {
  '~standard': {
    version: 1;
    vendor: string;
    validate: (
      v: unknown,
    ) => { value: T } | { issues: { message: string; path: [] }[] } | Promise<{ value: T }>;
    types?: { input: T; output: T };
  };
};

const schema = <T>(ok: (v: unknown) => v is T): Schema<T> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (v) => (ok(v) ? { value: v } : { issues: [{ message: 'bad value', path: [] }] }),
  },
});

type Topic<T> = {
  name: string;
  schema: Schema<T>;
  retention: { kind: 'last-n'; n: number } | { kind: 'compacted' };
  durability?: 'memory' | 'persistent';
};

export const count: Topic<number> = {
  name: 'count.v1',
  schema: schema((v): v is number => typeof v === 'number'),
  retention: { kind: 'last-n', n: 100 },
};

export const notes: Topic<string> = {
  name: 'notes.v1',
  schema: schema((v): v is string => typeof v === 'string'),
  retention: { kind: 'compacted' },
};

/** Kept in OPFS (ADR 0007): it survives a bus crash with no reset. */
export const saved: Topic<number> = {
  name: 'saved.v1',
  schema: schema((v): v is number => typeof v === 'number'),
  retention: { kind: 'last-n', n: 1000 },
  durability: 'persistent',
};

/** The current value per key, kept in OPFS. */
export const kept: Topic<string> = {
  name: 'kept.v1',
  schema: schema((v): v is string => typeof v === 'string'),
  retention: { kind: 'compacted' },
  durability: 'persistent',
};

/** What the test bootstrap reports about itself. */
export type Report = {
  id: string;
  resets: Record<string, number>;
  ports: number;
  seen: number;
  /** Offsets delivered per topic, in order, and how many deliveries carried a gap. */
  offsets: Record<string, number[]>;
  gaps: number;
  /** The last value a watch got, from the watch-pace fixture. */
  last?: unknown;
};

export const report: Topic<Report> = {
  name: 'report.v1',
  schema: schema((v): v is Report => typeof v === 'object' && v !== null),
  retention: { kind: 'last-n', n: 1000 },
};

/** A short log: five records while suspended lose two (ADR 0001 gap). */
export const small: Topic<number> = {
  name: 'small.v1',
  schema: schema((v): v is number => typeof v === 'number'),
  retention: { kind: 'last-n', n: 3 },
};

/** Object values per key, for the pool hub's freeze (ADR 0023, point 40). */
export const items: Topic<{ n: number; m?: Map<string, { y: number }> }> = {
  name: 'items.v1',
  schema: schema((v): v is { n: number } => typeof v === 'object' && v !== null && 'n' in v),
  retention: { kind: 'compacted' },
};

/** A schema that takes 100 ms: a record can land after its producer is gone. */
export const slow: Topic<string> = {
  name: 'slow.v1',
  schema: {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (v) => new Promise((r) => setTimeout(() => r({ value: String(v) }), 100)),
    },
  },
  retention: { kind: 'last-n', n: 100 },
};

const topics = [count, notes, report, small, saved, kept, items, slow];

const list: {
  '~isoloop': 'contracts';
  topics: Topic<unknown>[];
  get(name: string): Topic<unknown> | undefined;
} = {
  '~isoloop': 'contracts',
  topics,
  get: (name) => topics.find((t) => t.name === name),
};
export default list;
