// A headless isolate whose module takes 3 s to load, so it holds its place in the wake queue.
import { defineIsolate, type IsolateDefinition } from '@isoloop/runtime';

await new Promise((r) => setTimeout(r, 3000));

const def: IsolateDefinition = defineIsolate({ start() {} });
export default def;
