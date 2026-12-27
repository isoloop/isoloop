// The kernel's pure modules (packages/host/tsconfig.pure.json) decide, and leave
// workers, ports, timers, clocks and the DOM to the code around them. This
// checks the files that config lists, as part of `pnpm typecheck`:
//
// 1. Each type-checks without the browser's types, so `setTimeout`,
//    `performance` or `document` in one is an error.
// 2. Each takes values only from files in the list. Types may come from
//    anywhere, and errors in the files they come from don't count.
//
// It doesn't see `Date`, `Math.random` or `globalThis`, which are JavaScript's
// own, nor a call on an object whose type comes from a file outside the list
// and names a browser type: that type is unknown here.
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readPure } from './read-pure.ts';

export type Impurity = { file: string; line: number; message: string };

/** What in the files `config` lists breaks the two rules, with paths from `root`. */
export function impurities(config: string, root: string): Impurity[] {
  const { files, errors, values } = readPure(config, root);
  const listed = new Set(files);
  return [
    ...errors.map((e) => ({ file: relative(root, e.file), line: e.line, message: e.text })),
    ...values
      .filter((v) => !listed.has(v.from))
      .map((v) => ({
        file: relative(root, v.file),
        line: v.line,
        message: `${v.name === undefined ? 'loads' : `takes the value \`${v.name}\` from`} ${relative(root, v.from)}, which isn't in the list`,
      })),
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = resolve(import.meta.dirname, '../..');
  const found = impurities(resolve(root, 'packages/host/tsconfig.pure.json'), root);
  for (const { file, line, message } of found) console.error(`${file}(${line}): ${message}`);
  if (found.length > 0) {
    console.error(`pure modules: ${found.length} problem(s) (packages/host/tsconfig.pure.json)`);
    process.exitCode = 1;
  }
}
