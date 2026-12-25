# Core diagrams

How the Isoloop runtime is put together, for a developer evaluating it. Each diagram is an [Archify](https://github.com/tt-a1i/archify) candidate (`<name>.json`) and its rendered page (`<name>.html`). Both are committed, so nothing here needs Archify to build or view. The site (`isoloop/web`, ADR 0002, decision 6) fetches this folder at a sha on `main` and shows diagrams 1 to 8 on its "how it works" page.

Each page was rendered at the commit in its JSON's `meta.repository.revision`, and its cited sources link to the code there: `1b721ee` for `runtime-topology`, `placement`, `rendering` and `bus-crash-reattach`, `8ad7ec5` for `bus-publish`, `eaaa863` for `isolate-lifecycle` and `restart-own-worker`, `f825ffb` for `restart-pool`, and `452715e` for `mf-load`. The JSON's citations follow main (below), so their lines can differ from what a page links to until it's rendered again.

| Order | File | What it shows |
| --- | --- | --- |
| 1 | `runtime-topology` | Main thread, an own worker, a pool worker and the bus worker, and what talks to what |
| 2 | `placement` | The same three isolates in three own workers or in one pool, and what a pool saves and shares |
| 3 | `bus-publish` | A record through the bus: grants and size, schema, duplicates, the log, delivery and commits |
| 4 | `rendering` | A visual isolate's frame: the worker's document and recorder, the compositor's frame budget, the sanitising applier, the surface, and events and host calls coming back |
| 5 | `isolate-lifecycle` | The supervisor's states and transitions, with the default timings |
| 6 | `restart-own-worker` | An own worker crashes and restarts; a subscription with `from: 'committed'` replays from its committed offset |
| 7 | `restart-pool` | A member restarts alone after its own error, or the whole pool restarts after a worker failure |
| 8 | `bus-crash-reattach` | The bus worker crashes, a new one starts, and the isolates reattach |
| 9 | `mf-load` | An `mf:` source loads: the kernel reads the scheme, a worker imports the loader entry and starts its federation instance, and a second pool member reuses both |

Each page takes `?theme=light|dark`, which wins over the viewer's saved choice and the system setting.

## Keeping them true

`diagrams.test.ts` runs with the unit tests (`pnpm test:node`, project `diagrams`). It checks what the code can confirm:

- **Lifecycle states:** the lifecycle diagram's states are exactly the supervisor's `IsolateState`. The list in the test is a `Record<IsolateState, true>`, so `tsc` fails if a state is added or removed in the code without updating it.
- **Timings and limits:** the lifecycle and pool-restart labels match `DEFAULT_SUPERVISOR_CONFIG` (blocked after, killed after, restarts within the window). The bus diagram's commit label matches `DEFAULT_COMMIT_INTERVAL_MS`.
- **Rendering:** the frame budget on the compositor's card and in the "A frame" card matches `DEFAULT_FRAME_BUDGET_MS`, and the "Events back" card lists exactly `FORWARDED_EVENTS`, in order.
- **mf load:** the shown src reads as a scheme src, its remote and expose labels are what the loader splits it into, and the init fields are exactly InitSource's.
- **Placement:** the field the placement diagram names is the manifest's `pool`. In the placement and topology diagrams, a pool region is one thread, an own-worker region has one thread per isolate, and each region's isolate count matches its cards.
- **Sources:** citations follow main. Each one carries `anchor`, the text of its first cited line that occurs once in its file (`anchor_offset` lines into the range when that isn't its first line), and the test fails when that text isn't on its line.
  - **After moving or editing cited code,** run `node docs/diagrams/anchors.ts --fix`. It finds each citation again: a moved file by its name in the same package (ADR 0021 keeps file names on a move), then the anchor's one line in it.
  - **A citation it can't find needs a person:** the cited code changed, so the diagram may need redrawing.
- **Export's fonts:** each page has the `archify-fonts` element, and its script fills it with the fonts the page links. Without the element, Export gives no file; with it left empty, the file has no fonts inside.
- **Colours:** no shape is coloured by a `style` attribute, which `style-src 'self'` refuses.

It doesn't check layout, wording or arrows. When the code changes what a diagram shows, redraw it.

## Re-rendering

Archify isn't part of this repo's toolchain. To re-render after editing a JSON:

1. Install the Archify skill or CLI, and set each changed diagram's `meta.repository.revision` to the main commit you render from, so its page links to the lines its citations name. Archify's schema has no `anchor` or `anchor_offset`, so render from a copy of the JSON without them.
2. From the repo root, for each changed diagram, run:

   ```bash
   node <archify>/bin/archify.mjs finalize <type> docs/diagrams/<name>.json docs/diagrams/<name>.html \
     --repo-root . --quality showcase
   ```

   `<type>` is the JSON's `diagram_type`. If no Chrome is found, set `ARCHIFY_CHROME` to a Chromium executable, for example Playwright's.
3. Run `node docs/diagrams/externalize.mjs`. It moves each page's inline scripts and styles into the shared `viewer-<hash>.js` and `.css` files, so the pages run under `script-src 'self'` and `style-src 'self'`, as the [hosting guide](../guide/hosting.md)'s policy does, and deletes viewer files no page uses any more. The viewer's Export needs the fonts as text, so it also adds an empty `archify-fonts` data block and a shared script that fills it. A shape's `style="fill: …"` becomes a `fill` attribute.
4. Delete the `*.delivery.json`, `*.finalize*.json`, `*.browser-check.json` and review files Archify writes next to each page. They aren't committed.

## What the pages still need from a policy

Archify also writes per-node `style="--step:N"` attributes (the reveal animation's order) and embeds its fonts as `data:` URLs. Under `style-src 'self'` the animation plays without its stagger; under a `font-src` without `data:` the text falls back to system fonts. The diagrams read correctly either way.

**Export:** SVG works under `default-src 'self'`. For PNG, JPEG, WebP, WebM and the share cards, the viewer first loads the drawing as a `blob:` image, so they also need `img-src 'self' blob:`. Without it, they give no file. With it, PNG and JPEG give a file in Chromium, Firefox and WebKit, and WebP in Chromium and WebKit but not in Firefox. WebM and the share cards weren't tried with it. Export needs the page to be served over http: in Chromium and WebKit, a page opened straight from disk exports a file without the diagram's colours.
