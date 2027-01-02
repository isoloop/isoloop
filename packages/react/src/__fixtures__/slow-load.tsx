// Test pool member (#741): takes 500 ms to load. Each render works for
// `config.burnMs` and posts `config.name`.
import type { IsolateDefinition } from '@isoloop/runtime';
import { defineIsolate } from '../index';

await new Promise((resolve) => setTimeout(resolve, 500));

function Member({ config }: { config: unknown }) {
  const until = performance.now() + Number(Reflect.get(Object(config), 'burnMs'));
  while (performance.now() < until) {}
  const name: unknown = Reflect.get(Object(config), 'name');
  self.postMessage({ t: 'rendered', name });
  return <p>rendered</p>;
}

const isolate: IsolateDefinition = defineIsolate(Member);
export default isolate;
