import { readAll, readFile, remove } from './files';
import { frameOffset } from './frame';
import { syncHandle } from './handle';
import { BEGIN, DONE, readMarker } from './offsets';
import { nextOffset, scanSegment } from './recover';

/** A segment file: its first offset, and its name. */
export type Seg = { first: number; name: string };

/** The segment being appended to, held open: sync access handles are exclusive. */
export type Active = { name: string; handle: FileSystemSyncAccessHandle; size: number };

export type TopicFiles = {
  dir: FileSystemDirectoryHandle;
  /** Generation of the newest offsets slot written; 0 before the first. */
  generation: number;
  /** Ascending by first offset; ranges never overlap. */
  segments: Seg[];
  active: Active | undefined;
  /** Highest compaction generation in a segment name. */
  compactions: number;
  /** Retention waiting for a running compaction to finish. */
  deferredDrop: number | undefined;
  /** The offset after every segment safe mode set aside; 0 when none is. */
  quarantined: number;
};

// A segment is named after its first offset. A compaction's output also
// carries the compaction's generation, so it never takes the name of a
// segment it replaces: `0000000000000000.3.seg`.
export const SEGMENT: RegExp = /^(\d{16})(?:\.(\d+))?\.seg$/;

export const segmentName = (first: number, generation = 0): string =>
  `${String(first).padStart(16, '0')}${generation > 0 ? `.${generation}` : ''}.seg`;

/** Truncates the newest segment after its last intact frame; returns the head. */
export async function recoverNewest(files: TopicFiles, seg: Seg): Promise<number> {
  const handle = await syncHandle(await files.dir.getFileHandle(seg.name));
  try {
    const bytes = readAll(handle);
    const scan = scanSegment(bytes);
    if (scan.valid < bytes.length) {
      handle.truncate(scan.valid);
      handle.flush();
    }
    return nextOffset(scan, seg.first);
  } finally {
    handle.close();
  }
}

/** Deletes a topic's segments whose records all sit below `tail`. */
export async function dropBelow(files: TopicFiles, tail: number): Promise<void> {
  // A segment's records all sit below the next segment's first offset.
  let n = 0;
  while (n + 1 < files.segments.length && (files.segments[n + 1]?.first ?? 0) <= tail) n++;
  for (const seg of files.segments.splice(0, n)) {
    // oxlint-disable-next-line no-await-in-loop -- one file at a time
    await remove(files.dir, seg.name);
  }
}

/**
 * Finishes or undoes a compaction from its markers (see BEGIN): with `done`,
 * deletes the segments it replaced; with only `begin`, deletes its output.
 */
export async function settleCompaction(files: TopicFiles): Promise<void> {
  const done = await readMarker(files.dir, DONE);
  const begin = done ? undefined : await readMarker(files.dir, BEGIN);
  const replaced = new Set(done?.replaced);
  const suffix = begin ? `.${begin.generation}.seg` : undefined;
  // With `done`, its replaced segments go; with only `begin`, its output.
  const drop = (s: Seg): boolean =>
    replaced.has(s.name) || (suffix !== undefined && s.name.endsWith(suffix));
  for (const s of files.segments.filter(drop)) {
    // oxlint-disable-next-line no-await-in-loop -- one file at a time
    await remove(files.dir, s.name);
  }
  if (done)
    for (const name of done.replaced) {
      // A replaced segment no longer listed may still be on disk.
      // oxlint-disable-next-line no-await-in-loop
      await remove(files.dir, name);
    }
  files.segments = files.segments.filter((s) => !drop(s));
  await remove(files.dir, DONE);
  await remove(files.dir, BEGIN);
}

export async function readFrom(files: TopicFiles, fromOffset: number): Promise<Uint8Array[]> {
  let i = 0;
  while (i + 1 < files.segments.length && (files.segments[i + 1]?.first ?? 0) <= fromOffset) i++;
  for (; i < files.segments.length; i++) {
    const name = files.segments[i]?.name ?? '';
    const bytes =
      files.active?.name === name
        ? readAll(files.active.handle)
        : // oxlint-disable-next-line no-await-in-loop -- usually the first segment answers
          await readFile(files.dir, name);
    const frames = scanSegment(bytes).frames.filter((f) => frameOffset(f) >= fromOffset);
    if (frames.length > 0) return frames;
  }
  return [];
}
