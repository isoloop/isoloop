// The other end of the bus cases: publishes, requests or answers, as `config.role` says.
import { defineIsolate, type IsolateDefinition } from '@isoloop/runtime';
import { payload, stream, toHost, toIsolate } from '../contracts';
import { inWindow } from '../window';

export type BusRole = { role: 'publish' | 'request' | 'answer'; total: number; window: number };

const isRole = (config: unknown): config is BusRole =>
  typeof config === 'object' && config !== null && 'role' in config;

const def: IsolateDefinition = defineIsolate({
  start(ctx) {
    if (!isRole(ctx.config)) throw new Error('host bench: no role');
    const { role, total, window } = ctx.config;
    if (role === 'answer')
      ctx.bus.subscribe(toIsolate, (r) => void ctx.bus.reply(r, r.value), { from: 'earliest' });
    else if (role === 'publish')
      void inWindow(total, window, (seq) => ctx.bus.publish(stream, payload(seq)));
    else void inWindow(total, window, (seq) => ctx.bus.request(toHost, payload(seq)));
  },
});
export default def;
