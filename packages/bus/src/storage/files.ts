/** Small reads and writes on the files under the topics' folder. */
import { syncHandle } from './handle';

/** The file isn't there. Any other error (one still held, I/O) is not the same as missing. */
export const notFound = (e: unknown): boolean =>
  e instanceof DOMException && e.name === 'NotFoundError';

/** Topic names may hold characters a file name can't. */
export const dirName = (topic: string): string => encodeURIComponent(topic);

export async function defaultRoot(): Promise<FileSystemDirectoryHandle> {
  const origin = await navigator.storage.getDirectory();
  const isoloop = await origin.getDirectoryHandle('isoloop', { create: true });
  return isoloop.getDirectoryHandle('topics', { create: true });
}

export async function names(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = [];
  for await (const name of dir.keys()) out.push(name);
  return out;
}

/** Reads a whole file through a sync access handle, closing it after. */
export async function readFile(dir: FileSystemDirectoryHandle, name: string): Promise<Uint8Array> {
  const file = await dir.getFileHandle(name);
  const handle = await syncHandle(file);
  try {
    return readAll(handle);
  } finally {
    handle.close();
  }
}

export function readAll(handle: FileSystemSyncAccessHandle): Uint8Array {
  const bytes = new Uint8Array(handle.getSize());
  handle.read(bytes, { at: 0 });
  return bytes;
}

/** Writes a whole small file and flushes it. */
export async function writeFile(
  dir: FileSystemDirectoryHandle,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  const file = await dir.getFileHandle(name, { create: true });
  const handle = await syncHandle(file);
  try {
    handle.write(bytes, { at: 0 });
    handle.truncate(bytes.length);
    handle.flush();
  } finally {
    handle.close();
  }
}

/** Deletes a file; one already gone is fine. */
export async function remove(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
  try {
    await dir.removeEntry(name);
  } catch (e) {
    if (!notFound(e)) throw e;
  }
}
