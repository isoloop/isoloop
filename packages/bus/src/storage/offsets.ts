/** A topic's small frame files: the committed offsets' slots, and a compaction's markers. */
import { notFound, readFile } from './files';
import { frameOffset, scanFrames, unpack } from './frame';

// Committed offsets: two slot files written in turn, each one frame holding a
// generation and the offsets. A write killed halfway leaves a torn slot, and
// the other one, a generation older, is read instead: the old offsets or the
// new ones, never half. OPFS has no atomic rename for this.
export const SLOTS = ['offsets.0', 'offsets.1'] as const;

export type Commits = Record<string, number>;

const isCommits = (x: unknown): x is Commits =>
  typeof x === 'object' &&
  x !== null &&
  !Array.isArray(x) &&
  Object.values(x).every((v) => typeof v === 'number');

/** The newest intact slot of a topic: its generation and offsets. */
export async function readOffsets(
  dir: FileSystemDirectoryHandle,
): Promise<{ generation: number; commits: Commits }> {
  let best = { generation: 0, commits: {} };
  for (const slot of SLOTS) {
    let bytes: Uint8Array;
    try {
      // oxlint-disable-next-line no-await-in-loop -- two small files
      bytes = await readFile(dir, slot);
    } catch (e) {
      if (notFound(e)) continue;
      throw e;
    }
    const frame = scanFrames(bytes).frames[0];
    if (!frame) continue;
    const generation = frameOffset(frame);
    const commits = unpack(frame);
    if (generation > best.generation && isCommits(commits)) best = { generation, commits };
  }
  return best;
}

// Compaction (M2b task 10) writes its output next to the segments it
// replaces, then swaps. Two marker frames make a crash at any point safe:
// `compact.begin` (the generation) is on disk before any output, and
// `compact.done` (the generation and the replaced segments) once all output
// is. On open, a `done` finishes the swap and a lone `begin` rolls it back by
// deleting that generation's output, so a crash leaves the old segments or
// the new ones, never both.
export const BEGIN = 'compact.begin';
export const DONE = 'compact.done';

/** A marker frame: its generation and, for `done`, the segments it replaced. */
export async function readMarker(
  dir: FileSystemDirectoryHandle,
  name: string,
): Promise<{ generation: number; replaced: string[] } | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(dir, name);
  } catch (e) {
    if (notFound(e)) return undefined;
    throw e;
  }
  const frame = scanFrames(bytes).frames[0];
  if (!frame) return undefined;
  const value = unpack(frame);
  const replaced = Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : [];
  return { generation: frameOffset(frame), replaced };
}
