// Topics for the seeding tests, built by hand like contracts.ts: host may not
// import @isoloop/bus. The new version's schema holds the seed open until a
// test releases it, and says when a record sent meanwhile has arrived.
type Result = { value: number };
type Schema = {
  '~standard': {
    version: 1;
    vendor: string;
    validate: (v: unknown) => Result | Promise<Result>;
    types?: { input: number; output: number };
  };
};
export type Topic = {
  name: string;
  schema: Schema;
  reply?: Schema;
  retention: { kind: 'last-n'; n: number };
  durability?: 'memory' | 'persistent';
  seed?: { from: Topic; map: (v: unknown) => unknown };
};

/** The bus worker says `arrived` here; a test says `release`. */
export const GATE = 'isoloop-test-seed-gate';
/** Records from here on are sent during or after the seed; below it, they are history. */
export const LIVE = 1000;

const any: Schema = {
  '~standard': { version: 1, vendor: 'test', validate: (v) => ({ value: Number(v) }) },
};

/** Each bus worker loads its own copy of this module, so each seed has its own gate. */
let released: Promise<void> | undefined;
let channel: BroadcastChannel | undefined;
const gate = (): BroadcastChannel => (channel ??= new BroadcastChannel(GATE));
const release = (): Promise<void> =>
  (released ??= new Promise((resolve) => {
    gate().addEventListener('message', (e) => {
      if (e.data === 'release') resolve();
    });
  }));

const gated: Schema = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (v) => {
      const value = Number(v);
      if (value < LIVE) return release().then(() => ({ value }));
      gate().postMessage('arrived');
      return { value };
    },
  },
};

export const seedOld: Topic = {
  name: 'seed.v1',
  schema: any,
  retention: { kind: 'last-n', n: 100 },
  durability: 'persistent',
};
export const seedNew: Topic & { reply: Schema } = {
  ...seedOld,
  name: 'seed.v2',
  schema: gated,
  reply: any,
  seed: { from: seedOld, map: (v) => v },
};
/** Tells the calling isolate to send this number as a request. */
export const seedGo: Topic = {
  name: 'seed.go.v1',
  schema: any,
  retention: { kind: 'last-n', n: 100 },
};
/** What the isolates say, as text. */
export const seedOut: {
  name: string;
  schema: {
    '~standard': {
      version: 1;
      vendor: string;
      validate: (v: unknown) => { value: string };
      types?: { input: string; output: string };
    };
  };
  retention: Topic['retention'];
} = {
  name: 'seed.out.v1',
  schema: {
    '~standard': { version: 1, vendor: 'test', validate: (v) => ({ value: String(v) }) },
  },
  retention: { kind: 'last-n', n: 100 },
};

type Listed = Topic | typeof seedOut;
export type List = {
  '~isoloop': 'contracts';
  topics: Listed[];
  get(name: string): Listed | undefined;
};
export const listOf = (topics: Listed[]): List => ({
  '~isoloop': 'contracts',
  topics,
  get: (name) => topics.find((t) => t.name === name),
});
