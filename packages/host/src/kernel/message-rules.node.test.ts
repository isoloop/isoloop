import { describe, expect, it } from 'vitest';
import {
  callProblem,
  canvasSide,
  headOf,
  messageFate,
  patchAccepted,
  readyProblem,
  scrollOptions,
  stylesOf,
} from './message-rules';
import type { VersionVerdict } from './version';

/** A value the types refuse, as an isolate's own bootstrap could send it. */
const untyped = (value: unknown): never =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- malformed on purpose
  value as never;

describe('messageFate', () => {
  // `who` sent it; `other` is another isolate with the same id.
  const who = { id: 'A' };
  const other = { id: 'A' };
  const types = ['ready', 'patch', 'call', 'beat', 'error'];

  it.each([
    ['its id is its own', who, undefined],
    ['its id is its own and it is shutting down to sleep', who, who],
    ['it was stopped and its id is free', undefined, who],
    ['its id is free and nothing is shutting down', undefined, undefined],
    ['another one with its id is still shutting down', who, other],
  ])('%s: messages are handled, and one it does not know is counted', (_name, holder, closing) => {
    for (const t of types) expect(messageFate(who, holder, closing, t)).toBe('handle');
    expect(messageFate(who, holder, closing, undefined)).toBe('count');
  });

  it.each([
    ['it is shutting down', who],
    ['the new one is shutting down too', other],
    ['nothing is shutting down', undefined],
  ])('its id was spawned again, %s: only `bye` counts', (_name, closing) => {
    for (const t of [...types, undefined])
      expect(messageFate(who, other, closing, t)).toBe(undefined);
    expect(messageFate(who, other, closing, 'bye')).toBe('end');
  });

  it.each([
    ['asked, stopped', undefined, who, 'end'],
    ['asked, asleep', who, who, 'end'],
    ['not asked', who, undefined, undefined],
    ['not asked, while another one with its id shuts down', who, other, undefined],
    ['its id free, and it was not asked', undefined, undefined, undefined],
  ])('`bye`, %s: ends only a worker asked to shut down', (_name, holder, closing, fate) => {
    expect(messageFate(who, holder, closing, 'bye')).toBe(fate);
  });
});

const ok = (): VersionVerdict => ({ ok: true });
const old = (): VersionVerdict => ({
  ok: false,
  reason: 'isolate_too_old',
  message: 'built for 0.1, this host runs 0.2 to 0.3',
});
const asked = (): VersionVerdict => {
  throw new Error('asked for the version');
};

describe('readyProblem', () => {
  it.each([
    ['a surface, in the format', true, 'dom@1'],
    ['a surface, in the other format', true, 'dom@2'],
    ['headless', false, 'none'],
  ])('%s: accepted', (_name, surface, fmt) => {
    expect(readyProblem('A', surface, fmt, ['dom@1', 'dom@2'], ok)).toBeUndefined();
  });

  it.each([
    ['a surface, unknown', true, 'x', '"x"', 'dom@1 or dom@2'],
    ['a surface, headless code', true, 'none', '"none"', 'dom@1 or dom@2'],
    ['a surface, none given', true, untyped(undefined), 'undefined', 'dom@1 or dom@2'],
    ['headless, a format', false, 'dom@1', '"dom@1"', "'none' (headless)"],
    ['headless, none given', false, untyped(undefined), 'undefined', "'none' (headless)"],
  ])('%s: refused for its format, before its version', (_name, surface, fmt, renders, speaks) => {
    expect(readyProblem('A', surface, fmt, ['dom@1', 'dom@2'], asked)).toEqual({
      k: 'renderFmtMismatch',
      message: `The isolate renders ${renders}; this host speaks ${speaks}`,
    });
  });

  it('a version this host does not run: refused, with the reason', () => {
    expect(readyProblem('A', false, 'none', [], old)).toEqual({
      k: 'versionMismatch',
      reason: 'isolate_too_old',
      message: '"A" was built for 0.1, this host runs 0.2 to 0.3 (ADR 0012)',
    });
  });
});

describe('patchAccepted', () => {
  it.each([
    ['in the reported format', 'dom@1', 'dom@1', true],
    ['in another format', 'dom@1', 'dom@2', false],
    ['before `ready`', undefined, 'dom@1', false],
    ['before `ready`, without a format', undefined, untyped(undefined), false],
    ['from a headless isolate', 'none', 'none', false],
    ['from a headless isolate, in a format', 'none', 'dom@1', false],
  ])('%s', (_name, reported, fmt, accepted) => {
    expect(patchAccepted(reported, { fmt })).toBe(accepted);
  });

  it('nothing is read of a payload that comes before `ready`', () => {
    expect(patchAccepted(undefined, untyped(null))).toBe(false);
  });
});

describe('callProblem', () => {
  const dom = ['measure', 'focus', 'scrollIntoView', 'requestCanvas'] as const;
  const visual = { surface: {} };

  it.each(dom)('%s needs a surface', (method) => {
    expect(callProblem(method, {}, true, ['1'])).toEqual({
      code: 'no_surface',
      message: `${method}: a headless isolate has no surface (ADR 0008)`,
    });
    expect(callProblem(method, visual, false, ['1'])).toBeUndefined();
  });

  it('a node id that is no string: refused at once for `requestCanvas` only', () => {
    for (const id of [undefined, null, 1, {}]) {
      expect(callProblem('requestCanvas', visual, true, [id])).toEqual({
        code: 'not_found',
        message: 'requestCanvas: not a rendered node',
      });
      expect(callProblem('measure', visual, true, [id])).toBeUndefined();
    }
  });

  const granted = { grants: { navigate: true } };
  it.each([
    ['no grants', {}, true, ['/a'], 'forbidden', 'this isolate has no navigate grant (ADR 0002)'],
    [
      'a grant that is not `true`, before routing',
      { grants: { navigate: untyped(1) } },
      false,
      [1],
      'forbidden',
      'this isolate has no navigate grant (ADR 0002)',
    ],
    [
      'routing off, before the href',
      granted,
      false,
      [1],
      'routing_disabled',
      'routing is off (KernelConfig.routing)',
    ],
    ['no href', granted, true, [], 'invalid', 'href must be a string'],
    ['an href that is no string', granted, true, [1], 'invalid', 'href must be a string'],
  ])('navigate, %s: refused', (_name, manifest, routing, args, code, message) => {
    expect(callProblem('navigate', manifest, routing, args)).toEqual({
      code,
      message: `navigate: ${message}`,
    });
  });

  it('navigate, with the grant, routing and an href: accepted, headless too', () => {
    expect(callProblem('navigate', granted, true, ['/a'])).toBeUndefined();
    expect(callProblem('navigate', granted, true, [''])).toBeUndefined();
  });

  it.each([['nope', '"nope"'] as const, [undefined, 'undefined'] as const])(
    'a method this host does not know (%s): unsupported, whatever its arguments',
    (method, name) => {
      expect(callProblem(untyped(method), {}, false, untyped(null))).toEqual({
        code: 'unsupported',
        message: `Unknown host method ${name}`,
      });
    },
  );

  it('reads of the manifest only what the method needs', () => {
    const read: string[] = [];
    const manifest = {
      get surface() {
        read.push('surface');
        return {};
      },
      get grants() {
        read.push('grants');
        return { navigate: true };
      },
    };
    const reads = (method: string) => {
      read.length = 0;
      callProblem(untyped(method), manifest, true, ['1']);
      return [...read];
    };
    for (const method of dom) expect(reads(method)).toEqual(['surface']);
    expect(reads('navigate')).toEqual(['grants']);
    expect(reads('nope')).toEqual([]);
  });
});

describe('what is read of a payload', () => {
  it('stylesOf: the first 64 texts, or nothing', () => {
    expect(stylesOf(['a', 3, 'b', null])).toEqual(['a', 'b']);
    expect(stylesOf([1, ...Array.from({ length: 65 }, (_, i) => `${i}`)])).toEqual(
      Array.from({ length: 64 }, (_, i) => `${i}`),
    );
    for (const x of [undefined, 'p{}', {}, [], [1]]) expect(stylesOf(x)).toBeUndefined();
  });

  it('headOf: the first 8 tag names of at most 32 characters, or nothing', () => {
    const long = `a${'b'.repeat(31)}`;
    expect(headOf(['title', 'x-1', 'BAD', '1a', 'a b', '', 4, long, `${long}b`])).toEqual([
      'title',
      'x-1',
      long,
    ]);
    expect(headOf([1, ...'a b c d e f g h i'.split(' ')])).toEqual('a b c d e f g h'.split(' '));
    for (const x of [undefined, 'title', {}, [], ['<b>']]) expect(headOf(x)).toBeUndefined();
  });

  it('canvasSide: a whole number from 1 to 16,384, or nothing', () => {
    expect(canvasSide({ width: 1, height: 16_384 }, 'width')).toBe(1);
    expect(canvasSide({ width: 1, height: 16_384 }, 'height')).toBe(16_384);
    for (const width of [0, -1, 1.5, 16_385, Number.NaN, Infinity, '5', undefined])
      expect(canvasSide({ width }, 'width')).toBeUndefined();
    for (const size of [undefined, null, 5]) expect(canvasSide(size, 'width')).toBeUndefined();
  });

  it('scrollOptions: only the values the DOM knows', () => {
    for (const behavior of ['auto', 'instant', 'smooth'])
      expect(scrollOptions({ behavior })).toEqual({ behavior });
    for (const at of ['start', 'center', 'end', 'nearest'])
      expect(scrollOptions({ block: at, inline: at })).toEqual({ block: at, inline: at });
    expect(scrollOptions({ behavior: 'x', block: 1, inline: 'end', other: 'auto' })).toEqual({
      inline: 'end',
    });
    for (const x of [undefined, null, 'smooth']) expect(scrollOptions(x)).toEqual({});
  });
});
