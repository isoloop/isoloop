# M9 spike 2: large files, OPFS and page reads in Isoloop workers

The second spike from [M9 Large-file editor](m9-large-file-editor.md), decision 22, run on 2026-11-30 on `@isoloop/*@0.2.0-next.1`. The code is on the throwaway branch [`spike/m9-editor-opfs`](https://github.com/isoloop/web/tree/d8cfe6f5b7622dc4e996bd50bcc82037d3967c02/spikes/m9-editor-opfs) in `isoloop/web`, never merged; its README says how to run it, and `results.json` holds every round.

**What was built:**
- a host that writes a chosen file to OPFS with `createWritable`, and also hands the same `File` to the engine on the bus
- a headless **engine** isolate that reads an OPFS file with a sync access handle, reads a `File` from the bus directly, copies that `File` into OPFS, and parses NDJSON in slices that yield while it answers page requests
- a headless **generator** isolate that writes seeded NDJSON straight to OPFS
- the editor's files under OPFS `editor/`, apart from the bus's `isoloop/topics/`

## What we found

Everything the plan needs works on Chromium, Firefox and WebKit inside Isoloop workers. Two results change decision 9: a `File` handed over the bus arrives in a few milliseconds without its data being copied, and the main-thread OPFS write the plan chose is the slowest way in on Firefox. WebKit needs a persistent profile for OPFS at all. Ranges below are the spread of the three engines' medians, unless they say otherwise; the tables have each engine's median and range.

1. **A `File` in a bus record works, and nothing is copied.**
   - A memory topic with `file: z.instanceof(Blob)` takes the `File` the page got from a file input. `kernel.publish` resolved in 0.3–2 ms and the engine had it 0.7–7 ms after the call, for 60 MB and 200 MB alike (single rounds up to 9 and 11 ms). The engine sees a real `File`, with its `name` and `size`.
   - It passes the size check because `estimateSize` (`packages/bus/src/broker/size.ts`) counts a `Blob` as a plain object with no own fields, about 8 bytes. Structured clone hands over the handle, not the bytes.
   - On a `persistent` topic, `publish` rejects with `not_encodable` ("an instance of File can't be encoded"), on all three engines.
   - Two side effects: the bus's byte counts (devtools, `too_large`) see such a record as about 8 bytes, and the log keeps the handle, and with it the file, until retention removes the record.
2. **The engine can read the `File` itself, off the main thread.** `slice().arrayBuffer()` in 1 MB pieces read 60 MB in 133–232 ms and 200 MB in 504–745 ms (259–451 MB/s). That's one pass with no copy, which is all a first parse needs.
3. **Writing to OPFS from the main thread with `createWritable().write(file)` is slow on Firefox.** Firefox 159 took 3.1 s for 60 MB and 10.4 s for 200 MB (19 MB/s). `file.stream().pipeTo(writable)` took 0.46 s and 1.39 s there. Chromium 158 and WebKit 27.2 wrote 60 MB in 0.17–0.23 s and 200 MB in 0.58–0.80 s with `write`.
4. **Copying the `File` into OPFS in the engine's worker is the same speed everywhere.** With a sync access handle, 60 MB took 188–245 ms and 200 MB 607–852 ms on all three engines, with nothing on the main thread.
5. **Sync access handles read fast in an Isoloop worker on all three engines.**
   - 60 MB in 18–69 ms, 200 MB in 60–203 ms.
   - Chunk size matters only on Firefox: 256 KiB reads ran at 870–985 MB/s and 4 MB reads at 1,250–1,639 MB/s. Chromium and WebKit read at 2,090–3,330 MB/s whatever the chunk. 1 MB is a fair default.
   - The files had been written moments before, so these are warm reads.
6. **The generator isolate writes straight to OPFS:** 60 MB in 0.30–0.39 s and 200 MB in 0.96–1.22 s, with nothing crossing the main thread (decision 5).
7. **Page reads by `request` work while the engine parses, and their wait follows the slice length.**
   - A page of 500 lines is about 78,000 characters, which the bus counts as about 156 KB, under the 256 KiB limit. The engine served each page in under 1 ms from a line index built during the parse.
   - With 10 ms slices, replies came in 25 ms (Chromium), 36–38 ms (Firefox) and 47–50 ms (WebKit) at the median, 30–63 ms at p95, at 60 MB and 200 MB alike.
   - With 100 ms slices, they took 155–321 ms at the median and up to 520 ms.
   - Once the parse had finished, the same reads took 0.5–3 ms.
   - The main thread stayed free: a 10 ms timer was never more than 7 ms late, and Chromium reported no long task.
   - The parse itself, JSON plus a count per level and service, took 0.26–0.42 s for 60 MB and 0.81–1.39 s for 200 MB, over every round.
8. **WebKit has no OPFS in an ephemeral session.** In Playwright's default contexts, `navigator.storage.getDirectory()` fails with `UnknownError` on WebKit 27.2, so every OPFS step failed. With a persistent profile, all of them pass. Reading a `File` handed over the bus works in both. A private window in a real browser may behave like the ephemeral context; the bus already reports `open_failed` for persistent topics there.
9. **WebKit's quota was about 1 GB** (1,048,576,000 bytes) in this setup, against 10.7–11.3 GB on Chromium and Firefox. A 200 MB file, a copy and its output leave room, but not much more.
10. **A second tab can't open a file the first tab's engine holds.**
    - Creating a sync access handle on a file another tab has open fails: `NoModificationAllowedError` on Chromium and Firefox, `InvalidStateError` on WebKit.
    - Other files open normally.
    - The second tab's bus runs its persistent topics in memory and emits `bus:durability_degraded` with `another_tab`, as documented. The editor's own files under `editor/` don't interfere with the bus's `isoloop/topics/`.
11. **Zod's `eval` probe shows up as a CSP report on Firefox.** Zod 4 tries `new Function("")` once to decide whether it can compile schemas. Under `script-src 'self'` it's caught, but Firefox logs a violation. `z.config({ jitless: true })` in the contracts skips the probe.

## The numbers

Measured on 2026-11-30 on a desktop x64 CPU, 32 threads, 50 GB, Linux under WSL2, files on a local SSD, served from `localhost` by `vite preview` with `@isoloop/vite`'s CSP. Browsers from Playwright 1.65 in persistent contexts: Chromium 158, Firefox 159, WebKit 27.2. Packages: `@isoloop/*` 0.2.0-next.1, Vite 8.3.8, Zod 4.6.7. Three rounds per engine; each figure is the median, with the range in brackets. The files are seeded NDJSON logs: 60 MB is 62,919,543 bytes and 398,809 lines, 200 MB is 209,730,640 bytes and 1,325,666 lines. These figures come from one desktop on one day, for orientation; the bench run (decision 15) measures the editor properly.

### Getting a dropped file into the engine, 60 MB (ms)

| Way in | Chromium 158 | Firefox 159 | WebKit 27.2 |
| --- | --- | --- | --- |
| Main thread, `createWritable().write(file)` | 171 (170–173) | 3,106 (3,087–3,315) | 230 (194–237) |
| Main thread, `file.stream().pipeTo(writable)` | 267 (254–268) | 462 (450–498) | 218 (213–228) |
| `File` on the bus, published to delivered | 3 (3–11) | 2 (1–2) | 7 (6–7) |
| Engine reads the `File` directly, 1 MB pieces | 232 (230–241) | 133 (126–153) | 152 (148–172) |
| Engine copies the `File` to OPFS, sync handle | 245 (236–269) | 236 (227–263) | 188 (181–196) |

### The same, 200 MB (ms)

| Way in | Chromium 158 | Firefox 159 | WebKit 27.2 |
| --- | --- | --- | --- |
| Main thread, `createWritable().write(file)` | 576 (540–1,034) | 10,448 (10,229–11,517) | 802 (797–886) |
| Main thread, `file.stream().pipeTo(writable)` | 864 (850–942) | 1,387 (1,375–1,447) | 730 (714–820) |
| `File` on the bus, published to delivered | 0.7 (0.7–0.7) | 3 (2–3) | 3 (2–3) |
| Engine reads the `File` directly, 1 MB pieces | 745 (742–786) | 553 (498–629) | 504 (484–541) |
| Engine copies the `File` to OPFS, sync handle | 852 (841–913) | 738 (666–747) | 607 (597–612) |

### Reading an OPFS file with a sync access handle in the engine (ms)

| File, chunk | Chromium 158 | Firefox 159 | WebKit 27.2 |
| --- | --- | --- | --- |
| 60 MB, 256 KiB | 28 (26–31) | 69 (66–106) | 18 (18–19) |
| 60 MB, 1 MB | 28 (26–30) | 51 (50–72) | 18 (18–20) |
| 60 MB, 4 MB | 29 (28–31) | 48 (45–57) | 20 (19–21) |
| 200 MB, 256 KiB | 85 (82–89) | 203 (186–218) | 63 (60–72) |
| 200 MB, 1 MB | 87 (87–91) | 146 (129–160) | 69 (60–69) |
| 200 MB, 4 MB | 81 (81–95) | 122 (118–138) | 60 (59–71) |

### Generator isolate writing to OPFS (ms)

| Size | Chromium 158 | Firefox 159 | WebKit 27.2 |
| --- | --- | --- | --- |
| 60 MB | 315 (294–358) | 391 (372–459) | 295 (287–303) |
| 200 MB | 1,064 (995–1,182) | 1,219 (1,057–1,339) | 957 (908–982) |

### Page reads of 500 lines during a 200 MB parse (ms)

| Slice | Figure | Chromium 158 | Firefox 159 | WebKit 27.2 |
| --- | --- | --- | --- | --- |
| 10 ms | Reads per parse | 32 (32–33) | 29 (28–31) | 20 (20–25) |
| 10 ms | p50 | 25 (25–26) | 38 (36–38) | 50 (50–51) |
| 10 ms | p95 | 30 (29–30) | 47 (44–54) | 61 (58–61) |
| 10 ms | Parse | 918 (904–960) | 1,180 (1,179–1,309) | 1,064 (1,063–1,302) |
| 100 ms | p50 | 207 (205–209) | 321 (306–327) | 305 (303–309) |
| 100 ms | p95 | 210 (207–211) | 510 (413–520) | 312 (311–412) |
| either | After the parse, p50 | 0.5–0.6 | 2 | 2 |
| either | Worst lateness of a 10 ms timer on the main thread | 0.2–0.5 | 1–7 | 3 |

At 60 MB, the 10 ms-slice medians were 25 (Chromium), 36 (Firefox) and 47 (WebKit) ms, from 4–8 reads per parse.

<details>
<summary>Changes this suggests to the plan</summary>

- **Decision 9 (files through OPFS):** the shell hands a dropped file to the engine as a `File` on `file.opened`, a memory topic with `last-n` retention small enough that old handles go soon. The engine reads it directly for the first parse, and copies it into OPFS in its own worker with a sync access handle only if it needs random access later or the file must survive a reload. The shell never writes the file itself: `createWritable().write(file)` on the main thread took 3.1 s for 60 MB on Firefox, and the worker's copy is 0.2–0.9 s on every engine.
- **Decision 10 (topics):** `file.opened` carries `file?: File` as well as `path`. It stays a memory topic, since a persistent one rejects a `File` with `not_encodable`. The write-up should say the bus counts the record as about 8 bytes.
- **Decision 11 (output in pages):** pages of 500 lines fit under 256 KiB. The engine's slice length bounds how long a scroll waits during a parse: 10 ms slices gave 25–50 ms at the median, 100 ms slices 0.2–0.3 s. A slice of at most 10 ms suits the viewer. The parse runs outside any subscription handler, as here, so page requests are answered between slices.
- **Decision 5 (generator):** confirmed: it writes straight to OPFS in its own worker.
- **New: no OPFS.** Where `navigator.storage.getDirectory()` fails (WebKit in an ephemeral or private session), the editor still opens dropped files by reading the `File`, and builds its line index in memory. The generator and copies to OPFS are unavailable there, and the page says so.
- **New: one tab per file.** The engine closes its sync handle when a file closes, gives each open file its own OPFS name, and shows a clear message when another tab holds it.
- **New: quota.** WebKit's quota was about 1 GB here, so the editor keeps one copy and one output per file, and deletes both when the file closes.
- **New: `z.config({ jitless: true })`** in the contracts, so a strict CSP raises no report on Firefox.

</details>

<details>
<summary>Method</summary>

- `probe.mjs` opens the page in a persistent context for each engine and round, chooses the file with the file input, and calls each step in turn. OPFS is cleared before each file size, and the extra copies are removed as it goes, to stay under WebKit's quota.
- Write and read times are `performance.now()` around the whole operation, in the thread that does it. MB/s uses 1 MB = 1,048,576 bytes.
- "Published to delivered" is from `kernel.publish` to the moment the engine reports that file's id, polled every 20 ms by request, so it's an upper bound.
- The parse reads 1 MB at a time with the sync handle, records each line's start offset, decodes, splits and `JSON.parse`s each line and counts it by level and service. It yields with a `MessageChannel` message once a slice has run its length, and publishes progress at most every 100 ms.
- During the parse, the host sends page requests back to back (`kernel.request` on `results.page.v1`, 500 lines from a random start in the parsed part). After it, 20 more as the idle figure.
- Main-thread lateness is the worst delay of a 10 ms `setInterval`. Long tasks come from a `PerformanceObserver`, which only Chromium supports here.
- The second tab is a second page in the same context, reading the 200 MB file that the first tab's engine still holds, then a 60 MB one it doesn't.
- Memory wasn't measured.

</details>
