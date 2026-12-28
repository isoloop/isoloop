// A headless isolate that does nothing.
import { defineIsolate, type IsolateDefinition } from '@isoloop/runtime';

const def: IsolateDefinition = defineIsolate({ start() {} });
export default def;
