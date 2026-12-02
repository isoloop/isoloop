// No `TopicRef` and no Isoloop call in the file to tell: marked, not rewritten.
export interface Sink {
  // isoloop-migrate: publish takes (topic, value, { key }) since 0.2; check this type by hand
  publish(name: string, r: { key?: string; value: number }): void;
}
