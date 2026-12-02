import type { Handle } from './handles';

// A local type whose topic isn't a `TopicRef`: rewritten here only because
// the file also rewrites an Isoloop call through it.
interface Bus {
  publish(topic: Handle, value: number, opts?: { key?: string }): Promise<void>;
}

export function send(bus: Bus, h: Handle): void {
  void bus.publish(h, 1, { key: 'a' });
}
