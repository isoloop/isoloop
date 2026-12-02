import type { TopicRef } from '@isoloop/protocol';

// A local type that stands in for the bus or the kernel, as in plant-bench's
// `source.ts` (#551): its 0.1 `publish` member becomes the 0.2 shape, as the
// call through it does.
export interface BusLike {
  subscribe(
    topic: TopicRef<unknown, unknown, unknown, unknown>,
    fn: (r: { key?: string | undefined; value: unknown }) => void,
    opts: { from: 'earliest' | 'latest' },
  ): () => void;
  publish(
    topic: TopicRef<unknown, unknown, unknown, unknown>,
    r: { key?: string; value: unknown },
  ): Promise<unknown>;
}

export type Publisher = {
  publish<In>(topic: TopicRef<In, any, any, any>, rec: { value: In }): Promise<void>;
};

export type Arrow = {
  publish: (t: TopicRef<number, any, any, any>, r: { key?: string; value: number }) => void;
};

// Not the 0.1 shape, or not named `publish`: left alone.
export interface Other {
  publish(topic: TopicRef<number, any, any, any>, r: { value: number; at: number }): void;
  send(topic: TopicRef<number, any, any, any>, r: { key?: string; value: number }): void;
}

export function busSource(bus: BusLike, h: TopicRef<unknown, unknown, unknown, unknown>) {
  return (value: unknown, key?: string) => {
    void bus.publish(h, key === undefined ? { value } : { key, value });
  };
}
