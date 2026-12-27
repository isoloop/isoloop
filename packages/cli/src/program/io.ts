/*
 * What a command touches outside itself, so tests can run it in-process:
 * input and output streams, the environment, the working directory, files
 * and module loading.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type Io = {
  /** stdin, as chunks. */
  readonly stdin: AsyncIterable<string | Uint8Array>;
  readonly env: { readonly [name: string]: string | undefined };
  /** Writes to stdout as is. */
  readonly out: (text: string) => void;
  /** Writes to stderr as is. */
  readonly err: (text: string) => void;
  readonly cwd: string;
  /** The folder of the skills that ship with the CLI. */
  readonly skills: string;
  /** A file's text, or `undefined` when there's no such file. */
  readonly readFile: (path: string) => Promise<string | undefined>;
  /** Makes a folder and the ones above it. */
  readonly mkdir: (path: string) => Promise<void>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  /**
   * A folder's entries, or `undefined` when there's no such folder. A symlink
   * is `other`, so walking a tree never follows one.
   */
  readonly list: (path: string) => Promise<readonly DirEntry[] | undefined>;
  /** Imports a module by absolute path. */
  readonly load: (path: string) => Promise<unknown>;
};

/** One entry of a folder. */
export type DirEntry = { readonly name: string; readonly kind: 'file' | 'dir' | 'other' };

/** A path from the command line, resolved against `cwd`. */
export const resolvePath = (io: Io, path: string): string =>
  isAbsolute(path) ? path : resolve(io.cwd, path);

/** The real process's streams and files. */
export function nodeIo(skills: string): Io {
  return {
    stdin: process.stdin,
    env: process.env,
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    cwd: process.cwd(),
    skills,
    readFile: async (path) => {
      try {
        return await readFile(path, 'utf8');
      } catch (e) {
        if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return undefined;
        throw e;
      }
    },
    mkdir: async (path) => {
      await mkdir(path, { recursive: true });
    },
    writeFile: (path, text) => writeFile(path, text, 'utf8'),
    list: async (path) => {
      try {
        const entries = await readdir(path, { withFileTypes: true });
        return entries.map((e) => ({
          name: e.name,
          kind: e.isFile() ? 'file' : e.isDirectory() ? 'dir' : 'other',
        }));
      } catch (e) {
        if (e instanceof Error && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) {
          return undefined;
        }
        throw e;
      }
    },
    load: (path) => import(pathToFileURL(path).href),
  };
}
