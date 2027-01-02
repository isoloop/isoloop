// Contracts whose schemas return what can't be read or copied, for `'bad'`.
import { contracts, topic, type Contracts } from '../index';

const noText = (): never => {
  const thrown: unknown = Object.create(null);
  throw thrown;
};

const list: Contracts = contracts(
  // `'slow'` takes 50 ms, so what comes right after it is queued.
  topic('queued.v1', {
    schema: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) => {
          if (value === 'slow')
            return new Promise<{ value: unknown }>((r) => setTimeout(() => r({ value }), 50));
          return value === 'bad' ? new Proxy({ value }, { get: noText }) : { value };
        },
      },
    },
    retention: { kind: 'last-n', n: 10 },
  }),
  topic('asked.v1', {
    schema: {
      '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) },
    },
    reply: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) => ({
          value:
            value === 'bad'
              ? {
                  get late() {
                    return noText();
                  },
                }
              : value,
        }),
      },
    },
    retention: { kind: 'last-n', n: 10 },
  }),
);
export default list;
