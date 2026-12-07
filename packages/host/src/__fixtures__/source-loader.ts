// Test loader module for a source scheme (ADR 0027): counts its own
// evaluations and its loads in this worker, and gives an isolate that renders
// what it was loaded with. `rest` "throws" and "rejects" fail the load.
const KEY = Symbol.for('isoloop.test.source-loader');
const before: unknown = Reflect.get(self, KEY);
const evaluations = (typeof before === 'number' ? before : 0) + 1;
Reflect.set(self, KEY, evaluations);
let loads = 0;

type Ctx = { root?: Element };

export default {
  load(rest: string, data: unknown): unknown {
    if (rest === 'throws') throw new Error('no part named throws');
    if (rest === 'rejects') return Promise.reject(new Error('no part named rejects'));
    const n = ++loads;
    return {
      default: {
        start(ctx: Ctx): void {
          const out = document.createElement('span');
          out.setAttribute('class', 'src');
          out.textContent = `${rest}|${JSON.stringify(data)}|imports=${evaluations}|load=${n}`;
          ctx.root?.append(out);
        },
      },
    };
  },
};
