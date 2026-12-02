import type { Source } from './streams';

// An app's own `publish` on a receiver it can't name (#551, plant-bench's
// `engines.ts`): records with fields besides `value` and `key` can't be 0.1
// bus records, and a topic named by a string isn't a `TopicRef`.
export function alarms(src: Source, machine: string, value: number, limit: number, ts: number): void {
  src.publish('alarms', {
    id: `${machine}-${ts}`,
    machine,
    level: 'warn',
    value,
    limit,
    ts,
  });
  src.publish(`events`, { value });
}
