import { describe, expect, it } from 'vitest';
import type { IsolateState } from '../supervisor/machine';
import { afterClosed, keptByBus, mayRestart, startFate } from './lifecycle';

const STATES: readonly IsolateState[] = [
  'loading',
  'running',
  'blocked',
  'stopped',
  'crashed',
  'restarting',
  'failed',
  'suspended',
];

const never = (): never => {
  throw new Error('asked for nothing');
};

describe('startFate', () => {
  it.each([
    ['no worker with its id is left', false, false, 'start'],
    ['none is left any more, and it waited for one', false, true, 'start'],
    ['the last one still shuts down', true, false, 'wait'],
    ['the last one still shuts down, and it waits already', true, true, undefined],
  ] as const)('%s: %s, %s gives %s', (_name, closing, waiting, fate) => {
    expect(startFate(closing, waiting)).toBe(fate);
  });
});

describe('afterClosed', () => {
  it('does nothing when it started some other way, and asks for nothing more', () => {
    expect(afterClosed(false, never, never)).toBeUndefined();
  });

  it('does nothing when another isolate has its id, or none, whatever its state', () => {
    expect(afterClosed(true, () => false, never)).toBeUndefined();
  });

  it.each(STATES)('%s: starts one that restarts, and sends any other to the wake queue', (s) => {
    expect(
      afterClosed(
        true,
        () => true,
        () => s,
      ),
    ).toBe(s === 'restarting' ? 'start' : 'wake');
  });
});

it.each(STATES)('mayRestart, %s: only one that still waits for its restart', (s) => {
  expect(mayRestart(s)).toBe(s === 'restarting');
});

/** What `keptByBus` reads of an isolate in this state, in order. */
const readsOf = (state: IsolateState): string[] => {
  const log: string[] = [];
  keptByBus({
    manifest: {
      get surface() {
        log.push('surface');
        return undefined;
      },
    },
    sup: {
      get state() {
        log.push('state');
        return state;
      },
    },
  });
  return log;
};

describe('keptByBus', () => {
  it('asks for the surface between two looks at the state, and only of a sleeping one', () => {
    expect(readsOf('suspended')).toEqual(['state', 'surface', 'state']);
    expect(readsOf('stopped')).toEqual(['state', 'state']);
  });

  it.each(STATES)('%s: only a suspended one is kept, and only a headless one woken', (state) => {
    const suspended = state === 'suspended';
    const kept = (manifest: { surface?: unknown }) => keptByBus({ manifest, sup: { state } });
    expect(kept({})).toEqual({ wake: suspended, suspended });
    expect(kept({ surface: {} })).toEqual({ wake: false, suspended });
  });
});
