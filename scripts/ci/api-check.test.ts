import { describe, expect, it } from 'vitest';
import {
  bumpOf,
  changedJs,
  isSource,
  normaliseJs,
  removedNames,
  unannouncedJs,
} from './api-check.ts';

describe('removedNames (docs:check item 5)', () => {
  it('reports a name gone from every package, not one that moved', () => {
    const before = new Map([
      ['@x/a', new Set(['oldName', 'moved'])],
      ['@x/b', new Set(['kept'])],
    ]);
    const now = new Map([
      ['@x/a', new Set(['newName'])],
      ['@x/b', new Set(['kept', 'moved'])],
    ]);
    expect([...removedNames(before, now)]).toEqual(['oldName']);
  });
});

describe('isSource', () => {
  it("is a package's source, its hand-written types and its package.json, not its tests", () => {
    expect(isSource('packages/host/src/kernel/kernel.ts')).toBe(true);
    expect(isSource('packages/vite/client.d.ts')).toBe(true);
    expect(isSource('packages/vite/package.json')).toBe(true);
    expect(isSource('packages/vite/src/__fixtures__/app/package.json')).toBe(true);
    expect(isSource('packages/vite/tsdown.config.ts')).toBe(false);
    expect(isSource('packages/host/src/kernel/kernel.test.ts')).toBe(false);
    expect(isSource('packages/host/README.md')).toBe(false);
    expect(isSource('')).toBe(false);
  });
});

describe('bumpOf', () => {
  const bumped = new Map([
    ['@x/a', 'patch'],
    ['@x/b', 'minor'],
  ]);
  it("is the package's own bump, or for a package that is gone the strongest of any", () => {
    expect(bumpOf(bumped, { name: '@x/a', gone: false })).toBe('patch');
    expect(bumpOf(bumped, { name: '@x/c', gone: false })).toBeUndefined();
    expect(bumpOf(bumped, { name: '@x/c', gone: true })).toBe('minor');
    expect(bumpOf(new Map(), { name: '@x/c', gone: true })).toBeUndefined();
  });
});

const js = (files: Record<string, string>): Map<string, string> => new Map(Object.entries(files));

describe('the JS notice', () => {
  it("ignores tsdown's module comments and chunk hashes", () => {
    const before = '// src/kernel.ts\nconst a = 1;\nimport { b } from "./records-qo23ZEsQ.js";\n';
    const moved =
      '// src/kernel/kernel.ts\nconst a = 1;\n// ../protocol/dist/index.js\nimport { b } from "./records-Ab_cd-12.js";\n';
    expect(normaliseJs(moved)).toBe(normaliseJs(before));
    expect(normaliseJs('const a = 2;\n')).not.toBe(normaliseJs('const a = 1;\n'));
  });

  it('lists the packages whose JS changed with no changeset bumping them', () => {
    const before = new Map([
      ['@x/a', js({ 'index.js': 'one' })],
      ['@x/b', js({ 'index.js': 'one' })],
      ['@x/c', js({ 'index.js': 'one' })],
    ]);
    const now = new Map([
      ['@x/a', js({ 'index.js': 'two', 'extra.js': 'new' })],
      ['@x/b', js({ 'index.js': 'two' })],
      ['@x/c', js({ 'index.js': 'one' })],
    ]);
    expect(changedJs(js({ 'a.js': '1' }), js({ 'a.js': '1' }))).toEqual([]);
    expect(unannouncedJs(before, now, new Map([['@x/b', 'patch']]))).toEqual([
      { name: '@x/a', files: ['extra.js', 'index.js'] },
    ]);
  });
});
