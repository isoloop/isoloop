// No `TopicRef` and no Isoloop call in the file to tell: marked, not rewritten.
export interface Sink {
  publish(name: string, r: { key?: string; value: number }): void;
}
