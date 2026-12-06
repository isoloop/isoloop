import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveDir, archiveResults } from './archive.ts';
import { median, samplesFrom, summarise } from './extract.ts';

describe('archiveResults', () => {
  it('puts a round and bench under archive/ beside the out file', () => {
    expect(archiveDir('gate-results/gate.json', 2, 'throughput')).toBe(
      join('gate-results', 'archive', 'r2', 'throughput'),
    );
    expect(archiveDir('x.json', 1, 'pools')).toBe(join('.', 'archive', 'r1', 'pools'));
  });

  it('copies every raw file, matrix ones included, and skips a missing folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gate-archive-'));
    const results = join(dir, 'bench-results');
    mkdirSync(results);
    writeFileSync(join(results, 'bus-matrix-memory-10-chromium.json'), '{"a":1}');
    const out = join(dir, 'gate-results', 'gate.json');
    const to = archiveResults(results, out, 3, 'throughput');
    expect(to).toBe(join(dir, 'gate-results', 'archive', 'r3', 'throughput'));
    expect(readFileSync(join(to ?? '', 'bus-matrix-memory-10-chromium.json'), 'utf8')).toBe(
      '{"a":1}',
    );
    expect(archiveResults(join(dir, 'nope'), out, 1, 'pools')).toBeNull();
  });
});

const files = (o: Record<string, unknown>) => new Map(Object.entries(o));

describe('samplesFrom', () => {
  it('reads throughput, with the storage as a note', () => {
    const s = samplesFrom(
      files({
        'bus-throughput-persistent-webkit.json': {
          deliveredPerSec: 57_521,
          latencyMs: { p95: 221 },
          storage: 'memory (open_failed)',
        },
      }),
    );
    expect(s).toEqual([
      expect.objectContaining({
        id: 'throughput.persistent.deliveredPerSec',
        engine: 'webkit',
        better: 'higher',
        value: 57_521,
        notes: ['storage: memory (open_failed)'],
      }),
      expect.objectContaining({
        id: 'throughput.persistent.latencyP95',
        better: 'lower',
        value: 221,
      }),
    ]);
  });

  it('ignores the M5b matrix files, which are never gated', () => {
    const report = { deliveredPerSec: 1000, latencyMs: { p95: 5 }, storage: 'memory' };
    const names = [
      'bus-matrix-memory-1-chromium.json',
      'bus-matrix-memory-100-webkit.json',
      'bus-matrix-pertask-chromium.json',
      'bus-single-firefox.json',
      'bus-zod-chromium.json',
    ];
    expect(samplesFrom(files(Object.fromEntries(names.map((n) => [n, report]))))).toEqual([]);
  });

  it('reads click-to-paint with the main thread as the native side', () => {
    const [p95, overhead] = samplesFrom(
      files({
        'click-to-paint-firefox-random.json': {
          isolate: { p95: 20 },
          main: { p95: 12 },
          overhead: { p95: 8 },
        },
      }),
    );
    expect(p95).toMatchObject({
      id: 'click-to-paint.random.p95',
      engine: 'firefox',
      value: 20,
      native: { label: 'main thread', value: 12 },
    });
    expect(overhead).toMatchObject({ id: 'click-to-paint.random.overheadP95', value: 8 });
  });

  it('reads memory per kind on Chromium, and pools with own workers as the native side', () => {
    const s = samplesFrom(
      files({
        'memory-per-isolate.json': { results: { react: { medianMB: 9.1 } } },
        'pools.json': {
          summary: {
            webkit: { own: { startMs: 300, pssMB: 90 }, pooled: { startMs: 120, pssMB: 40 } },
          },
        },
      }),
    );
    expect(s.map((x) => [x.id, x.engine, x.value, x.native?.value])).toEqual([
      ['memory.react.perIsolateMB', 'chromium', 9.1, undefined],
      ['pools.pooled.startMs', 'webkit', 120, 300],
      ['pools.pooled.pssMB', 'webkit', 40, 90],
    ]);
  });

  it('skips unknown files and missing figures', () => {
    expect(
      samplesFrom(files({ 'other.json': {}, 'bus-throughput-memory-chromium.json': {} })),
    ).toEqual([]);
  });
});

const sample = (value: number, native: number) => ({
  id: 'click-to-paint.random.p95',
  bench: 'click-to-paint',
  engine: 'chromium',
  unit: 'ms',
  better: 'lower' as const,
  value,
  native: { label: 'main thread', value: native },
});

describe('summarise', () => {
  it('folds rounds into median and spread per id and engine', () => {
    const [m] = summarise([[sample(10, 5)], [sample(14, 6)], [sample(12, 7)]]);
    expect(m).toMatchObject({
      values: [10, 14, 12],
      median: 12,
      spread: { min: 10, max: 14, range: 4, relative: 0.333 },
      native: { values: [5, 6, 7], median: 6 },
    });
  });

  it('takes the mean of the middle two for an even count', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});
