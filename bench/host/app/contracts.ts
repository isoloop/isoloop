// The bench's topics: a stream the host reads, and two requestable ones.
import { contracts, topic, unchecked } from '@isoloop/bus';

/** What the isolates send: about 200 bytes with the bus's own fields. */
export type Payload = { seq: number; pad: string };
export const payload = (seq: number): Payload => ({ seq, pad: 'x'.repeat(80) });

/** Published by an isolate and read by the host. */
export const stream = topic('host-bench.stream.v1', {
  schema: unchecked<Payload>(),
  retention: { kind: 'last-n', n: 50_000 },
});

/** Requested by the host and answered by an isolate. */
export const toIsolate = topic('host-bench.to-isolate.v1', {
  schema: unchecked<Payload>(),
  reply: unchecked<Payload>(),
  retention: { kind: 'last-n', n: 10_000 },
});

/** Requested by an isolate and answered by the host. */
export const toHost = topic('host-bench.to-host.v1', {
  schema: unchecked<Payload>(),
  reply: unchecked<Payload>(),
  retention: { kind: 'last-n', n: 10_000 },
});

export default contracts(stream, toIsolate, toHost);
