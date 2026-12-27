// The kernel's pure modules (packages/host/tsconfig.pure.json) decide, and leave
// workers, ports, timers, clocks and the DOM to the code around them. This
// checks the files that config lists, as part of `pnpm typecheck`:
//
// 1. Each type-checks without the browser's types, so `setTimeout`,
//    `performance` or `document` in one is an error.
// 2. Each takes values only from files in the list. Types may come from
//    anywhere, with `import type`, and errors in the files they come from don't
//    count.
// 3. None hides a browser name with a `@ts-` comment or `declare`, and no file
//    they lead to has a `/// <reference>` line.
//
// Each listed file says so in a comment (MARK), so one that's dropped from the
// list, or never added, is an error.
//
// It doesn't see `Date`, `Math.random` or `globalThis`, which are JavaScript's
// own, nor a call on an object whose type comes from a file outside the list
// and names a browser type: that type is unknown here.
// Nor does it see `import()` of a computed path, code in a string
// (`Function('…')`), what a value typed `any` holds, or `declare global` in a
// file that a type comes from.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readPure } from './read-pure.ts';

/** What a comment in each listed file says. */
const MARK = 'Pure: listed in packages/host/tsconfig.pure.json';

export type Impurity = { file: string; line: number; message: string };

/** What breaks the rules in the files `config` lists, with paths from `root`. */
export function impurities(config: string, root: string): Impurity[] {
  const { files, errors, values } = readPure(config, root);
  const listed = new Set<string>(files);
  const marked = globSync('packages/*/src/**/*.{ts,tsx}', { cwd: root })
    .map((f) => resolve(root, f))
    .filter((f) => readFileSync(f, 'utf8').includes(MARK));
  const about = (file: string, message: string): Impurity => ({
    file: relative(root, file),
    line: 1,
    message,
  });
  return [
    ...marked
      .filter((f) => !listed.has(f))
      .map((f) => about(f, `is marked as pure, but isn't in ${relative(root, config)}`)),
    ...files
      .filter((f) => existsSync(f) && !marked.includes(f))
      .map((f) => about(f, `is listed as pure, but has no comment \`${MARK}\``)),
    ...errors.map((e) => ({ file: relative(root, e.file), line: e.line, message: e.text })),
    ...values
      .filter((v) => !listed.has(v.from))
      .map((v) => ({
        file: relative(root, v.file),
        line: v.line,
        message:
          v.name === undefined
            ? `loads ${relative(root, v.from)}, which isn't in the list (for types alone, use \`import type\`)`
            : `takes the value \`${v.name}\` from ${relative(root, v.from)}, which isn't in the list`,
      })),
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // The repo, or the folder given (pure.test.ts).
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, '../..'));
  const found = impurities(resolve(root, 'packages/host/tsconfig.pure.json'), root);
  for (const { file, line, message } of found) console.error(`${file}(${line}): ${message}`);
  if (found.length > 0) {
    console.error(`pure modules: ${found.length} problem(s) (packages/host/tsconfig.pure.json)`);
    process.exitCode = 1;
  }
}
