import type { Handle } from './handles';

// A local type whose topic isn't a `TopicRef`: rewritten here only because
// the file also rewrites an Isoloop call through it.
interface Bus {
  publish(topic: Handle, r: { key?: string; value: number }): Promise<void>;
}

export function send(bus: Bus, h: Handle): void {
  void bus.publish(h, { key: 'a', value: 1 });
}
