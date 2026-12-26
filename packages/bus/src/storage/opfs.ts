import type { LogStorage, StoredState } from '../engine/types';
import { defaultRoot, dirName, names, readFile, writeFile } from './files';
import { decodeFrame, frameOffset, pack } from './frame';
import { syncHandle } from './handle';
import { BEGIN, DONE, readOffsets, SLOTS, type Commits } from './offsets';
import { scanSegment } from './recover';
import { quarantineNewest, quarantinedHead } from './safe-mode';
import {
  SEGMENT,
  dropBelow,
  readFrom,
  recoverNewest,
  segmentName,
  settleCompaction,
  type Active,
  type Seg,
  type TopicFiles,
} from './segments';

/** Segment files roll over past this size (design §6.2). */
export const SEGMENT_BYTES: number = 4 * 1024 * 1024;
/** Group commit: a batch is written after this long… */
export const COMMIT_MS = 5;
/** …or once it holds this many records, whichever comes first. */
export const COMMIT_RECORDS = 256;

/** Where a compaction has got to; the test hook stops there to stand in for a crash. */
export type CompactionStep = 'begin' | 'output' | 'done';

export type OpfsStorageOptions = {
  /** Directory the topics live under. Default `isoloop/topics` in the origin's OPFS root. */
  root?: FileSystemDirectoryHandle;
  segmentBytes?: number;
  commitMs?: number;
  commitRecords?: number;
  /** Tests only: awaited at each step of a compaction. */
  onCompactionStep?: (step: CompactionStep) => void | Promise<void>;
};

/** Whether compaction keeps a record, from its offset and key. */
type Keep = (offset: number, key: string | undefined) => boolean;

/**
 * Persistent topics in the Origin Private File System (ADR 0007, design §6.2).
 * One directory per topic, holding segment files of length-prefixed, CRC'd
 * frames (frame.ts), each named after its first offset. Writes go through
 * sync access handles, so this runs in a dedicated worker only: the bus
 * worker.
 *
 * `appendBatch` buffers; a group commit writes the buffer every `commitMs` or
 * every `commitRecords` records, and `flush()` resolves once everything
 * appended before it is written and flushed to disk.
 */
export class OpfsStorage implements LogStorage {
  readonly kind = 'opfs' as const;
  readonly #opts: Required<Omit<OpfsStorageOptions, 'root' | 'onCompactionStep'>>;
  readonly #onStep: OpfsStorageOptions['onCompactionStep'];
  #root: FileSystemDirectoryHandle | undefined;
  readonly #rootOption: FileSystemDirectoryHandle | undefined;
  readonly #topics = new Map<string, TopicFiles>();
  readonly #pending = new Map<string, Uint8Array[]>();
  /** Offsets to write at the next commit, per topic: the latest call wins. */
  readonly #offsets = new Map<string, Commits>();
  /** Retention to apply after the next commit's writes, per topic. */
  readonly #drops = new Map<string, number>();
  #count = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #waiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  /** A failed commit fails every flush after it: the files may be behind memory. */
  #failed: Error | undefined;
  /** Commits run one at a time, in order: opening a segment is async. */
  #chain: Promise<void> = Promise.resolve();
  /** Per topic: the compaction running, and the one queued behind it. */
  readonly #rewrites = new Map<
    string,
    { running: Promise<void>; queued?: { keep: Keep; promise: Promise<void> } | undefined }
  >();
  #closing = false;

  constructor(opts: OpfsStorageOptions = {}) {
    this.#rootOption = opts.root;
    this.#onStep = opts.onCompactionStep;
    this.#opts = {
      segmentBytes: opts.segmentBytes ?? SEGMENT_BYTES,
      commitMs: opts.commitMs ?? COMMIT_MS,
      commitRecords: opts.commitRecords ?? COMMIT_RECORDS,
    };
  }

  /** Whether this context can use OPFS sync access handles at all. */
  static available(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.storage?.getDirectory === 'function' &&
      typeof FileSystemFileHandle !== 'undefined' &&
      'createSyncAccessHandle' in FileSystemFileHandle.prototype
    );
  }

  /**
   * Recovery (M2b task 7): finds every topic on disk, truncates a torn tail
   * off each topic's newest segment, and restores committed offsets. A frame
   * corrupted inside a segment is skipped on every read (recover.ts).
   */
  async open(): Promise<StoredState> {
    const root = (this.#root ??= this.#rootOption ?? (await defaultRoot()));
    const state: StoredState = { topics: [], offsets: {} };
    const found = await Promise.all(
      (await names(root)).map(async (entry) => {
        const topic = decodeURIComponent(entry);
        const files = await this.#files(topic);
        await settleCompaction(files);
        const saved = await readOffsets(files.dir);
        files.generation = saved.generation;
        if (Object.keys(saved.commits).length > 0) state.offsets[topic] = saved.commits;
        const first = files.segments[0];
        const last = files.segments.at(-1);
        // Offsets a quarantined segment used are skipped, never reused (I5).
        const floor = files.quarantined;
        if (first === undefined || last === undefined)
          return floor > 0 ? { topic, tail: floor, head: floor } : undefined;
        const head = Math.max(floor, await recoverNewest(files, last));
        return { topic, tail: first.first, head };
      }),
    );
    for (const t of found) if (t) state.topics.push(t);
    state.topics.sort((a, b) => (a.topic < b.topic ? -1 : 1));
    return state;
  }

  async #files(topic: string): Promise<TopicFiles> {
    const known = this.#topics.get(topic);
    if (known) return known;
    const root = (this.#root ??= this.#rootOption ?? (await defaultRoot()));
    const dir = await root.getDirectoryHandle(dirName(topic), { create: true });
    const segments: Seg[] = [];
    let compactions = 0;
    const all = await names(dir);
    for (const name of all) {
      const m = SEGMENT.exec(name);
      if (m?.[1] === undefined) continue;
      segments.push({ first: Number(m[1]), name });
      compactions = Math.max(compactions, Number(m[2] ?? 0));
    }
    segments.sort((a, b) => a.first - b.first);
    const files: TopicFiles = {
      dir,
      generation: 0,
      segments,
      active: undefined,
      compactions,
      deferredDrop: undefined,
      quarantined: quarantinedHead(all),
    };
    this.#topics.set(topic, files);
    return files;
  }

  appendBatch(topic: string, encoded: Uint8Array[]): void {
    let list = this.#pending.get(topic);
    if (!list) {
      list = [];
      this.#pending.set(topic, list);
    }
    for (const frame of encoded) list.push(frame);
    this.#count += encoded.length;
    if (this.#count >= this.#opts.commitRecords) this.#commitSoon(0);
    else this.#commitSoon(this.#opts.commitMs);
  }

  flush(o: { now?: boolean } = {}): Promise<void> {
    if (this.#failed !== undefined) return Promise.reject(this.#failed);
    if (o.now && (this.#count > 0 || this.#offsets.size > 0 || this.#drops.size > 0))
      this.#commitSoon(0);
    if (this.#count === 0 && this.#offsets.size === 0 && this.#drops.size === 0) {
      // Nothing waiting, but a commit may still be writing: wait for it.
      return this.#chain.then(() => {
        if (this.#failed !== undefined) throw this.#failed;
      });
    }
    return new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
  }

  #commitSoon(ms: number): void {
    if (this.#timer !== undefined) {
      if (ms > 0) return;
      clearTimeout(this.#timer);
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#commit();
    }, ms);
  }

  /** Takes the pending batch and queues its write behind any commit still running. */
  #commit(): Promise<void> {
    const batch = [...this.#pending];
    const offsets = [...this.#offsets];
    const drops = [...this.#drops];
    const waiters = this.#waiters;
    this.#pending.clear();
    this.#offsets.clear();
    this.#drops.clear();
    this.#count = 0;
    this.#waiters = [];
    this.#chain = this.#chain.then(() => this.#run(batch, offsets, drops, waiters));
    return this.#chain;
  }

  async #run(
    batch: [string, Uint8Array[]][],
    offsets: [string, Commits][],
    drops: [string, number][],
    waiters: { resolve: () => void; reject: (e: Error) => void }[],
  ): Promise<void> {
    try {
      if (this.#failed !== undefined) throw this.#failed;
      for (const [topic, frames] of batch) {
        // Topics commit one after another, in order.
        // oxlint-disable-next-line no-await-in-loop
        const files = this.#topics.get(topic) ?? (await this.#files(topic));
        // oxlint-disable-next-line no-await-in-loop
        await this.#write(files, frames);
      }
      // Offsets after records, so a commit never points past what's on disk.
      for (const [topic, commits] of offsets) {
        // oxlint-disable-next-line no-await-in-loop
        const files = this.#topics.get(topic) ?? (await this.#files(topic));
        // oxlint-disable-next-line no-await-in-loop
        await this.#writeOffsets(files, commits);
      }
      for (const [topic, tail] of drops) {
        // oxlint-disable-next-line no-await-in-loop
        const files = this.#topics.get(topic) ?? (await this.#files(topic));
        if (this.#rewrites.has(topic)) {
          // The compaction may be reading these segments; it drops them after its swap.
          files.deferredDrop = Math.max(tail, files.deferredDrop ?? 0);
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop
        await dropBelow(files, tail);
      }
      for (const w of waiters) w.resolve();
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      this.#failed = err;
      for (const w of waiters) w.reject(err);
    }
  }

  /** Writes frames to a topic's segments, rolling over at `segmentBytes`. */
  async #write(files: TopicFiles, frames: Uint8Array[]): Promise<void> {
    let i = 0;
    while (i < frames.length) {
      const first = frames[i] ?? new Uint8Array();
      let active = files.active;
      if (!active || (active.size > 0 && active.size + first.length > this.#opts.segmentBytes)) {
        // oxlint-disable-next-line no-await-in-loop -- one roll at a time
        active = await this.#roll(files, frameOffset(first));
      }
      // As many frames as fit in this segment, in one write.
      let bytes = 0;
      let j = i;
      while (j < frames.length) {
        const len = frames[j]?.length ?? 0;
        if (j > i && active.size + bytes + len > this.#opts.segmentBytes) break;
        bytes += len;
        j++;
      }
      const chunk = new Uint8Array(bytes);
      let at = 0;
      for (let k = i; k < j; k++) {
        const f = frames[k] ?? new Uint8Array();
        chunk.set(f, at);
        at += f.length;
      }
      const written = active.handle.write(chunk, { at: active.size });
      if (written !== bytes) throw new Error(`short write: ${written} of ${bytes} bytes`);
      active.size += bytes;
      active.handle.flush();
      i = j;
    }
  }

  async #roll(files: TopicFiles, first: number): Promise<Active> {
    if (files.active) {
      files.active.handle.flush();
      files.active.handle.close();
    }
    const name = segmentName(first);
    const file = await files.dir.getFileHandle(name, { create: true });
    const handle = await syncHandle(file);
    const active: Active = { name, handle, size: handle.getSize() };
    files.active = active;
    files.segments.push({ first, name });
    return active;
  }

  saveOffsets(offsets: Record<string, Record<string, number>>): void {
    for (const [topic, commits] of Object.entries(offsets))
      this.#offsets.set(topic, { ...commits });
    this.#commitSoon(this.#opts.commitMs);
  }

  /** Writes the next generation to the slot not holding the newest one. */
  async #writeOffsets(files: TopicFiles, commits: Commits): Promise<void> {
    const generation = files.generation + 1;
    const slot = SLOTS[generation % 2] ?? SLOTS[0];
    await writeFile(files.dir, slot, pack(generation, commits));
    files.generation = generation;
  }

  dropBelow(topic: string, tail: number): void {
    // Applied at the next commit, after its writes: the segments to delete
    // may not be written yet.
    this.#drops.set(topic, Math.max(tail, this.#drops.get(topic) ?? 0));
    this.#commitSoon(this.#opts.commitMs);
  }

  /**
   * Compaction on disk (M2b task 10): rewrites a topic's sealed segments,
   * keeping the records `keep` accepts, and swaps the output in. The newest
   * segment, which appends go to, is left alone, so appends during a
   * compaction land after it. Runs in the background one segment at a time,
   * each step queued with the commits, so a commit waits for one segment at
   * most. A call while one runs queues one more run, with the latest `keep`.
   */
  rewrite(topic: string, keep: Keep): Promise<void> {
    const state = this.#rewrites.get(topic);
    if (state?.queued) {
      state.queued.keep = keep;
      return state.queued.promise;
    }
    if (state) {
      const queued = {
        keep,
        promise: state.running.then(() => {
          const s = this.#rewrites.get(topic);
          const next = s?.queued?.keep ?? keep;
          if (s) {
            s.queued = undefined;
            s.running = this.#compact(topic, next);
          }
          return s?.running;
        }),
      };
      state.queued = queued;
      return queued.promise;
    }
    const running = this.#compact(topic, keep);
    this.#rewrites.set(topic, { running });
    return running;
  }

  /** The topic's compaction, if one is running or queued; resolves when it ends. */
  compacting(topic: string): Promise<void> {
    const state = this.#rewrites.get(topic);
    return (state?.queued?.promise ?? state?.running ?? Promise.resolve()).then(() => {});
  }

  /** Runs `fn` in the commit chain, between commits. */
  #step<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#chain = this.#chain.then(() => fn().then(resolve, reject));
    });
  }

  async #compact(topic: string, keep: Keep): Promise<void> {
    try {
      await this.#compactOnce(topic, keep);
    } finally {
      const state = this.#rewrites.get(topic);
      if (state && !state.queued) this.#rewrites.delete(topic);
    }
  }

  async #compactOnce(topic: string, keep: Keep): Promise<void> {
    const files = await this.#files(topic);
    // What was appended before the call is compacted too: on disk first.
    await this.flush();
    // A compaction an earlier failure left behind is finished or undone first.
    await this.#step(() => settleCompaction(files));
    // Sealed segments only: the newest one is where appends go.
    const inputs = files.segments.slice(0, -1);
    if (inputs.length === 0) return;
    const generation = files.compactions + 1;
    const replaced: Seg[] = [];
    const outputs: Seg[] = [];
    let out: Active | undefined;
    const closeOut = (): void => {
      out?.handle.flush();
      out?.handle.close();
      out = undefined;
    };
    let begun = false;
    let done = false;
    try {
      for (const input of inputs) {
        if (this.#closing) throw new Error('storage closed');
        // oxlint-disable-next-line no-await-in-loop -- one segment per step
        const wrote = await this.#step(async () => {
          const frames = scanSegment(await readFile(files.dir, input.name)).frames;
          const kept = frames.filter((f) => {
            const rec = decodeFrame(f);
            return keep(rec.offset, rec.key);
          });
          if (kept.length === frames.length) {
            // Nothing to drop: the segment stays, and output after it starts a new file.
            closeOut();
            return false;
          }
          if (!begun) {
            await writeFile(files.dir, BEGIN, pack(generation, []));
            files.compactions = generation;
            begun = true;
          }
          replaced.push(input);
          for (const f of kept) {
            if (!out || (out.size > 0 && out.size + f.length > this.#opts.segmentBytes)) {
              closeOut();
              const seg = { first: frameOffset(f), name: segmentName(frameOffset(f), generation) };
              // oxlint-disable-next-line no-await-in-loop -- output files open one at a time
              const file = await files.dir.getFileHandle(seg.name, { create: true });
              // oxlint-disable-next-line no-await-in-loop
              const handle = await syncHandle(file);
              out = { name: seg.name, handle, size: 0 };
              outputs.push(seg);
            }
            const n = out.handle.write(f, { at: out.size });
            if (n !== f.length) throw new Error(`short write: ${n} of ${f.length} bytes`);
            out.size += n;
          }
          out?.handle.flush();
          return true;
        });
        if (wrote) {
          // oxlint-disable-next-line no-await-in-loop
          await this.#onStep?.(replaced.length === 1 ? 'begin' : 'output');
        }
      }
      if (!begun) return;
      await this.#step(() => {
        closeOut();
        return Promise.resolve();
      });
      // Whatever superseded a dropped record was appended before `keep` said
      // so: once that is on disk, the swap can't lose a key.
      await this.flush();
      await this.#step(async () => {
        await writeFile(
          files.dir,
          DONE,
          pack(
            generation,
            replaced.map((s) => s.name),
          ),
        );
        done = true;
      });
      await this.#onStep?.('done');
      await this.#step(async () => {
        const gone = new Set(replaced.map((s) => s.name));
        const segments = files.segments.filter((s) => !gone.has(s.name));
        segments.push(...outputs);
        segments.sort((a, b) => a.first - b.first);
        files.segments = segments;
        await settleCompaction(files);
        if (files.deferredDrop !== undefined) {
          await dropBelow(files, files.deferredDrop);
          files.deferredDrop = undefined;
        }
      });
    } catch (e) {
      // Undone now if possible; otherwise the markers undo or finish it on the next open.
      if (!done && begun) {
        await this.#step(async () => {
          closeOut();
          await settleCompaction(files);
        }).catch(() => {});
      }
      throw e;
    }
  }

  /**
   * The frames of the segment holding `fromOffset`, from that offset on. When
   * that segment has none left (its tail was corrupt), the next one's. Empty
   * past the newest record.
   */
  async readSegment(topic: string, fromOffset: number): Promise<Uint8Array[]> {
    const files = await this.#files(topic);
    // In the chain, so a compaction's swap never deletes a file mid-read.
    return this.#step(() => readFrom(files, fromOffset));
  }

  /** Safe mode: call before `open`. See safe-mode.ts. */
  async quarantineNewest(): Promise<string[]> {
    const root = (this.#root ??= this.#rootOption ?? (await defaultRoot()));
    return quarantineNewest(root);
  }

  /** Segment files of a topic, oldest first. For tests and metrics. */
  async segments(topic: string): Promise<string[]> {
    return (await this.#files(topic)).segments.map((s) => s.name);
  }

  /** Writes what's pending, then releases every file handle. */
  async bytes(topic: string): Promise<number> {
    const files = this.#topics.get(topic);
    if (!files) return 0;
    let total = 0;
    for (const seg of files.segments) {
      if (files.active?.name === seg.name) total += files.active.handle.getSize();
      // oxlint-disable-next-line no-await-in-loop -- one file at a time
      else total += (await (await files.dir.getFileHandle(seg.name)).getFile()).size;
    }
    return total;
  }

  /** Orphaned topics only: nothing may be pending for it (ADR 0003, decision 19). */
  async deleteTopic(topic: string): Promise<boolean> {
    const files = this.#topics.get(topic);
    const root = this.#root;
    if (!files || !root) return false;
    files.active?.handle.close();
    files.active = undefined;
    this.#topics.delete(topic);
    await root.removeEntry(dirName(topic), { recursive: true });
    return true;
  }

  async close(): Promise<void> {
    // A running compaction stops at its next step and is undone.
    this.#closing = true;
    await Promise.all(
      [...this.#rewrites.values()].map((s) => (s.queued?.promise ?? s.running).catch(() => {})),
    );
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    if (this.#count > 0 || this.#offsets.size > 0 || this.#drops.size > 0) void this.#commit();
    await this.#chain;
    for (const files of this.#topics.values()) {
      files.active?.handle.close();
      files.active = undefined;
    }
    this.#topics.clear();
  }
}
