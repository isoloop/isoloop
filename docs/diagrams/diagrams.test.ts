// The core diagrams (docs/diagrams/*.json, rendered with Archify) describe the
// runtime. This checks the parts of them that the code can confirm, so a
// change to the supervisor, the pool field or a default that isn't redrawn
// fails here. It doesn't check layout, wording or arrows.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { citations, problemOf } from './anchors.ts';
import { DEFAULT_COMMIT_INTERVAL_MS } from '../../packages/protocol/src/topics/commits.ts';
import { DEFAULT_FRAME_BUDGET_MS } from '../../packages/host/src/render/compositor.ts';
import { FORWARDED_EVENTS } from '../../packages/host/src/render/events.ts';
import { srcKind } from '../../packages/host/src/kernel/sources.ts';
import { splitId } from '../../packages/federation/src/remote/remotes.ts';
import type { InitSource } from '../../packages/protocol/src/messages/isolate.ts';
import type { IsolateManifest } from '../../packages/host/src/kernel/kernel-types.ts';
import {
  DEFAULT_SUPERVISOR_CONFIG,
  type IsolateState,
} from '../../packages/host/src/supervisor/machine.ts';

type Labelled = { id?: string; label?: string; sublabel?: string; wraps?: string[] };
type Card = { title?: string; items?: string[] };
type Participant = Labelled & { sources?: { anchor?: string }[] };
type Diagram = {
  cards?: Card[];
  participants?: Participant[];
  meta: { repository?: { revision?: string } };
  components?: Labelled[];
  boundaries?: Labelled[];
  states?: Labelled[];
  transitions?: Labelled[];
  flows?: Labelled[];
  messages?: Labelled[];
};

const dir = new URL('./', import.meta.url);
const NAMES = [
  'runtime-topology',
  'placement',
  'bus-publish',
  'rendering',
  'isolate-lifecycle',
  'restart-own-worker',
  'restart-pool',
  'bus-crash-reattach',
  'mf-load',
] as const;

const read = (name: string): Diagram =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the diagram's JSON, checked below
  JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8')) as Diagram;

const label = (items: Labelled[] | undefined, id: string): string => {
  const found = items?.find((x) => x.id === id);
  if (found?.label === undefined) throw new Error(`no labelled item ${id}`);
  return found.label;
};

/** How the diagrams write a duration: 400 ms, 10 s. */
/** The same members, in any order, and no duplicates. */
const sameMembers = (
  actual: readonly (string | undefined)[],
  expected: readonly string[],
): void => {
  expect(actual).toHaveLength(expected.length);
  expect(new Set(actual)).toEqual(new Set(expected));
};

const duration = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`);

// Every state the supervisor has, as a record so `tsc` fails when one is added
// or removed and this list isn't updated.
const STATES: Record<IsolateState, true> = {
  loading: true,
  running: true,
  blocked: true,
  stopped: true,
  crashed: true,
  restarting: true,
  failed: true,
  suspended: true,
};

// What `init` carries for a scheme src, as a record so `tsc` fails when a
// field is added or removed and this list isn't updated.
const INIT_SOURCE: Record<keyof InitSource, true> = {
  scheme: true,
  loader: true,
  rest: true,
  data: true,
};

// The manifest field that places an isolate in a pool.
const POOL_FIELD = 'pool' satisfies keyof IsolateManifest;

describe('core diagrams', () => {
  it('has exactly the nine diagrams, each with its rendered page', () => {
    const json = readdirSync(dir).filter((f) => f.endsWith('.json'));
    sameMembers(
      json.map((f) => f.replace(/\.json$/, '')),
      NAMES,
    );
    for (const name of NAMES) expect(existsSync(new URL(`${name}.html`, dir))).toBe(true);
  });

  // In SVG, <link> isn't a void element: one inside an <svg> becomes the parent
  // of everything after it, and none of that is drawn (externalize.mjs).
  it('keeps every <link> out of the <svg> it would swallow', () => {
    for (const name of NAMES) {
      const html = readFileSync(new URL(`${name}.html`, dir), 'utf8');
      for (const [svg] of html.matchAll(/<svg[\s>][\s\S]*?<\/svg>/g)) {
        expect(svg, `${name}.html has a <link> inside an <svg>`).not.toMatch(/<link[\s>]/);
      }
    }
  });

  // The viewer's Export reads the fonts as text from #archify-fonts, and gives
  // no file without it (#760). It can't be a <style>, which `style-src 'self'`
  // refuses, so a data block holds them, filled by a script (externalize.mjs).
  it.each(NAMES)('%s: Export finds the fonts the page links', (name) => {
    const html = readFileSync(new URL(`${name}.html`, dir), 'utf8');
    expect(html).not.toMatch(/<style[\s>]/);
    expect(html.match(/<[^>]*\bid="archify-fonts"[^>]*>/g)).toEqual([
      '<script type="text/plain" id="archify-fonts">',
    ]);

    const filled = { textContent: '' };
    const page = { getElementById: (id: string) => (id === 'archify-fonts' ? filled : null) };
    const scripts = [...html.matchAll(/<script src="\.\/(viewer-[0-9a-f]{10}\.js)" defer>/g)];
    expect(scripts).toHaveLength(1);
    runInNewContext(readFileSync(new URL(scripts[0]?.[1] ?? '', dir), 'utf8'), { document: page });

    const linked = [...html.matchAll(/href="\.\/(viewer-[0-9a-f]{10}\.css)"/g)]
      .map((m) => readFileSync(new URL(m[1] ?? '', dir), 'utf8'))
      .filter((css) => css.includes('@font-face'));
    expect(linked).toHaveLength(1);
    // Compared as booleans: a failed comparison would print 90 KB of fonts.
    expect(filled.textContent === linked[0]).toBe(true);
    expect(filled.textContent).toMatch(/url\(["']?data:font\/woff2/);
  });

  // The reveal order (`--step:N`) may stay: without it only the stagger is lost.
  it.each(NAMES)('%s: no shape is coloured by a style attribute', (name) => {
    const html = readFileSync(new URL(`${name}.html`, dir), 'utf8');
    for (const [svg] of html.matchAll(/<svg[\s>][\s\S]*?<\/svg>/g)) {
      const styles = [...svg.matchAll(/ style="([^"]*)"/g)].map((m) => m[1] ?? '');
      expect(styles.filter((s) => !/^--step:\d+$/.test(s))).toEqual([]);
    }
  });

  // Citations follow main: each one's anchor is the text of a line it cites.
  // `node docs/diagrams/anchors.ts --fix` finds a moved one again.
  it("keeps every citation's anchor on its line", () => {
    const root = new URL('../../', import.meta.url);
    const readRepo = (p: string): string | undefined => {
      const url = new URL(p, root);
      return existsSync(url) ? readFileSync(url, 'utf8') : undefined;
    };
    for (const name of NAMES) {
      const json: unknown = JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
      const cites = citations(json);
      expect(cites.length, name).toBeGreaterThan(0);
      for (const c of cites) expect(problemOf(c, readRepo), `${name}: ${c.label}`).toBeUndefined();
    }
  });

  it('lifecycle: the same states as the supervisor', () => {
    const states = (read('isolate-lifecycle').states ?? []).map((s) => s.id);
    sameMembers(states, Object.keys(STATES));
  });

  it("lifecycle: the supervisor's default timings and restart limit", () => {
    const d = read('isolate-lifecycle');
    const cfg = DEFAULT_SUPERVISOR_CONFIG;
    expect(label(d.transitions, 't-slow')).toBe(`no beat ${duration(cfg.blockedAfterMs)}`);
    expect(label(d.transitions, 't-kill')).toBe(`no beat ${duration(cfg.killAfterMs)}`);
    expect(label(d.transitions, 't-again')).toBe(
      `under ${cfg.maxRestarts} in ${duration(cfg.withinMs)}`,
    );
    expect(label(read('restart-pool').messages, 'b-dead')).toMatch(
      new RegExp(`^no beat ${duration(cfg.killAfterMs)}\\b`),
    );
  });

  it('bus publish: the default commit interval', () => {
    expect(label(read('bus-publish').flows, 'f-commits')).toBe(
      `commits / ${duration(DEFAULT_COMMIT_INTERVAL_MS)}`,
    );
  });

  it("rendering: the compositor's default frame budget", () => {
    const d = read('rendering');
    const comp = d.components?.find((c) => c.id === 'comp');
    expect(comp?.sublabel).toMatch(new RegExp(`^${DEFAULT_FRAME_BUDGET_MS} ms a frame\\b`));
    const frame = d.cards?.find((c) => c.title === 'A frame')?.items?.join(' ') ?? '';
    expect(frame).toContain(`${DEFAULT_FRAME_BUDGET_MS} ms by default`);
  });

  it('rendering: the event types the EventBridge forwards', () => {
    const items = read('rendering').cards?.find((c) => c.title === 'Events back')?.items ?? [];
    const line = items.find((i) => i.startsWith('Forwarded as they happen: '));
    const listed = (line ?? '')
      .replace(/^Forwarded as they happen: /, '')
      .replace(/\.$/, '')
      .split(', ');
    expect(listed).toEqual([...FORWARDED_EVENTS]);
  });

  it('placement: the manifest field that picks a pool', () => {
    const kernel = read('placement').components?.find((c) => c.id === 'kernel');
    expect(kernel?.sublabel).toBe(`manifest.${POOL_FIELD} decides`);
  });

  // A pool is one worker whatever its size; an own worker holds one isolate.
  it('placement and topology: threads and isolates add up', () => {
    for (const name of ['placement', 'runtime-topology'] as const) {
      const d = read(name);
      for (const b of d.boundaries ?? []) {
        const m = /^(Own workers?|Pool[^·]*)· (\d+) threads? · (\d+) isolates?$/.exec(
          b.label ?? '',
        );
        if (!m) continue;
        const [, kind = '', threads, isolates] = m.map((x) => x?.trim());
        // A card stands for its leading count ("2 visual members"), or one isolate.
        const counted = (b.wraps ?? [])
          .map((id) => /^(\d+) /.exec(label(d.components, id))?.[1] ?? '1')
          .reduce((n, x) => n + Number(x), 0);
        expect(Number(isolates), `${name}: ${b.label}`).toBe(counted);
        if (kind.startsWith('Pool')) expect(Number(threads), `${name}: ${b.label}`).toBe(1);
        else expect(Number(threads), `${name}: ${b.label}`).toBe(Number(isolates));
      }
    }
  });

  it('mf load: the shown src reads as a scheme src, split as the labels say', () => {
    const d = read('mf-load');
    const sources = { mf: { loader: 'x' } };
    const shown = /src: '([^']+)'/.exec(label(d.messages, 'm-spawn'))?.[1] ?? '';
    const kind = srcKind(shown, sources);
    const rest = /^load\('([^']+)'/.exec(label(d.messages, 'm-load'))?.[1];
    expect(kind).toEqual({ kind: 'scheme', scheme: 'mf', rest });
    expect(srcKind('mff:x', sources).kind).toBe('unknown');
    const parts = splitId(rest ?? '');
    expect(parts).toBeDefined();
    const remote = d.participants?.find((p) => p.id === 'remote');
    expect(remote?.sublabel).toBe(`${parts?.remote}: remoteEntry.js`);
    expect(label(d.messages, 'm-get')).toContain(`get('./${parts?.expose}')`);
  });

  it("mf load: init's source fields are exactly InitSource's", () => {
    const init = label(read('mf-load').messages, 'm-init');
    const fields = /source: \{ ([^}]+) \}/.exec(init)?.[1]?.split(', ') ?? [];
    sameMembers(fields, Object.keys(INIT_SOURCE));
  });

  it("mf load: the federation runtime's share strategy stays loaded-first", () => {
    const fed = read('mf-load').participants?.find((p) => p.id === 'federation');
    const anchors = (fed?.sources ?? []).map((s) => s.anchor);
    expect(anchors).toContain("shareStrategy: 'loaded-first',");
  });

  // The pages are public: they say how it works and don't cite ADRs or
  // decision numbers. The `anchor` fields may; the pages don't carry them.
  it.each(NAMES)('%s: the rendered page names no ADR or decision number', (name) => {
    const html = readFileSync(new URL(`${name}.html`, dir), 'utf8');
    expect(html).not.toMatch(/\bADR\b|decision \d/i);
  });
});
