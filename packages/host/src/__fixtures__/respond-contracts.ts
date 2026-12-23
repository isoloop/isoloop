// Contracts for the `kernel.respond` tests, built by hand like contracts.ts:
// host may not import @isoloop/bus. `json` schemas implement Standard JSON
// Schema, which `agents.expose` needs.
type Std<T> = {
  version: 1;
  vendor: string;
  validate: (v: unknown) => { value: T } | { issues: { message: string; path: [] }[] };
  types?: { input: T; output: T };
  jsonSchema?: { input: (o: unknown) => object; output: (o: unknown) => object };
};
type Schema<T> = { '~standard': Std<T> };

const plain = <T>(ok: (v: unknown) => v is T): Schema<T> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (v) => (ok(v) ? { value: v } : { issues: [{ message: 'bad value', path: [] }] }),
  },
});

const json = <T>(ok: (v: unknown) => v is T): Schema<T> => ({
  '~standard': {
    ...plain(ok)['~standard'],
    jsonSchema: { input: () => ({ type: 'object' }), output: () => ({ type: 'object' }) },
  },
});

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export type Page = { n: number };
export type Answer = { n: number; by: string };
/** What the calling isolate publishes for each request it made. */
export type Outcome =
  | { n: number; ok: true; reply: Answer }
  | { n: number; ok: false; code: string };

type Topic<T = unknown, R = unknown> = {
  name: string;
  schema: Schema<T>;
  reply?: Schema<R>;
  retention: { kind: 'last-n'; n: number };
  durability?: 'memory' | 'persistent';
  tool?: { description: string; readOnly: boolean };
};

const isPage = (v: unknown): v is Page => isObject(v) && typeof v.n === 'number';
const isAnswer = (v: unknown): v is Answer =>
  isObject(v) && typeof v.n === 'number' && typeof v.by === 'string';

/** Requestable, in memory. Keeps 2,000 records, so 1,001 requests are never dropped. */
export const page: Topic<Page, Answer> & { reply: Schema<Answer> } = {
  name: 'respond.page.v1',
  schema: plain(isPage),
  reply: plain(isAnswer),
  retention: { kind: 'last-n', n: 2000 },
};

/** Requestable and kept in OPFS. */
export const saved: Topic<Page, Answer> & { reply: Schema<Answer> } = {
  name: 'respond.saved.v1',
  schema: plain(isPage),
  reply: plain(isAnswer),
  retention: { kind: 'last-n', n: 100 },
  durability: 'persistent',
};

/** Requestable and exposed to agents. */
export const tool: Topic<Page, Answer> & { reply: Schema<Answer> } = {
  name: 'respond.tool.v1',
  schema: json(isPage),
  reply: json(isAnswer),
  retention: { kind: 'last-n', n: 100 },
  tool: { description: 'A tool', readOnly: true },
};

/** Not requestable. */
export const told: Topic<number> = {
  name: 'respond.told.v1',
  schema: plain((v): v is number => typeof v === 'number'),
  retention: { kind: 'last-n', n: 100 },
};

/** Tells the calling isolate to request a page: the value is the page's `n`. */
export const go: Topic<number> = {
  name: 'respond.go.v1',
  schema: plain((v): v is number => typeof v === 'number'),
  retention: { kind: 'last-n', n: 100 },
};

/** What the calling isolate got back. */
export const out: Topic<Outcome> = {
  name: 'respond.out.v1',
  schema: plain((v): v is Outcome => isObject(v) && typeof v.n === 'number'),
  retention: { kind: 'last-n', n: 100 },
};

const topics: Topic<any, any>[] = [page, saved, tool, told, go, out];

const list: {
  '~isoloop': 'contracts';
  topics: Topic<any, any>[];
  get(name: string): Topic<any, any> | undefined;
} = {
  '~isoloop': 'contracts',
  topics,
  get: (name) => topics.find((t) => t.name === name),
};
export default list;
