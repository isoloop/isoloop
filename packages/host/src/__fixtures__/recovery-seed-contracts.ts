// Contracts for the `bus:seed_rejected` test, built by hand like contracts.ts:
// host may not import @isoloop/bus. Both topics are in memory, and the new one
// follows the old one, so a record is mapped as soon as it is published.
type Result = { value: string } | { issues: { message: string; path: (string | number)[] }[] };
type Schema = {
  '~standard': {
    version: 1;
    vendor: string;
    validate: (v: unknown) => Result;
    types?: { input: string; output: string };
  };
};
type Topic = {
  name: string;
  schema: Schema;
  retention: { kind: 'last-n'; n: number };
  seed?: { from: Topic; map: (v: unknown) => unknown; follow: boolean };
};

const schema = (validate: (v: unknown) => Result): Schema => ({
  '~standard': { version: 1, vendor: 'test', validate },
});

/** Takes any text. */
export const source: Topic = {
  name: 'recovery.seed.v1',
  schema: schema((v) => ({ value: String(v) })),
  retention: { kind: 'last-n', n: 100 },
};

/** Refuses `refused`; its `map` throws on `throws` and returns a promise for `promise`. */
export const follower: Topic = {
  name: 'recovery.seed.v2',
  schema: schema((v) =>
    v === 'refused'
      ? { issues: [{ message: 'not this one', path: ['deep', 1] }] }
      : { value: String(v) },
  ),
  retention: { kind: 'last-n', n: 100 },
  seed: {
    from: source,
    follow: true,
    map: (v) => {
      if (v === 'throws') throw new Error('no map');
      return v === 'promise' ? Promise.resolve(v) : v;
    },
  },
};

const topics = [source, follower];
const list: {
  '~isoloop': 'contracts';
  topics: Topic[];
  get(name: string): Topic | undefined;
} = {
  '~isoloop': 'contracts',
  topics,
  get: (name) => topics.find((t) => t.name === name),
};
export default list;
