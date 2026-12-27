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
// The config only lists the files. The options are here (OPTIONS), so nothing in
// it, or in a config it extends, can switch the check off. Each listed file
// says so in a comment (MARK): one that's dropped from the list, or never
// added, is an error. One that loses both at once isn't noticed.
//
// It doesn't see `Date`, `Math.random` or `globalThis`, which are JavaScript's
// own, nor a call on an object whose type comes from a file outside the list
// and names a browser type: that type is unknown here.
// Nor does it see `import()` of a computed path, code in a string
// (`Function('…')`), what a value typed `any` holds, `declare` inside a
// namespace, or a global declared in a file that a type comes from
// (`declare global`, or a `.d.ts` that is a script).
import { globSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { readComments, readPure } from './read-pure.ts';

/**
 * No browser and no Node: `lib` is JavaScript alone, and `types` is empty. The
 * rest are the options of tsconfig.base.json that change what a type or an
 * import means; the host's typecheck has the others too. `skipLibCheck` would
 * skip a listed `.d.ts`, so it's left out.
 */
const OPTIONS = {
  target: 'es2022',
  lib: ['ES2022'],
  types: [],
  module: 'esnext',
  moduleResolution: 'bundler',
  customConditions: ['@isoloop/source'],
  verbatimModuleSyntax: true,
  resolveJsonModule: true,
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noEmit: true,
};

/** What a comment in each listed file says. */
const MARK = 'Pure: listed in packages/host/tsconfig.pure.json';

/** Which of the files say MARK in a comment. A string that says it doesn't count. */
function markedOf(files: string[], root: string): Set<string> {
  // Parsing them all would take a while: MARK's last word is in few.
  const maybe = files.filter((f) => readFileSync(f, 'utf8').includes('tsconfig.pure.json'));
  const said = readComments(maybe, root);
  return new Set(maybe.filter((f) => said.get(f)?.includes(MARK)));
}

/** TypeScript advises adding the browser to `lib`; this says what to do here. */
const advised = (text: string): string => {
  const [said = text, advice = ''] = text.split(/ (?=Do you need to |Try changing the 'lib')/);
  return said.startsWith('Cannot find name') || advice.includes("'dom'")
    ? `${said} A pure module has nothing of the browser's or Node's: take the value as a parameter, or move this code to a file that isn't pure.`
    : said;
};

export type Impurity = { file: string; line: number; message: string };

/** What breaks the rules in the files `config` lists, with paths from `root`. */
export function impurities(config: string, root: string, caseSensitive?: boolean): Impurity[] {
  const { files, errors, values } = readPure(config, OPTIONS, root, caseSensitive);
  const said = errors.map((e) => ({
    file: relative(root, e.file),
    line: e.line,
    message: advised(e.text),
  }));
  if (files.length === 0) return said;
  const listed = new Set<string>(files);
  const all = globSync('packages/*/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', {
    cwd: root,
    exclude: (f) => /(^|[\\/])(node_modules|dist)$/.test(f),
  });
  const marked = markedOf([...new Set([...files, ...all.map((f) => resolve(root, f))])], root);
  const about = (file: string, message: string): Impurity => ({
    file: relative(root, file),
    line: 1,
    message,
  });
  return [
    ...[...marked]
      .filter((f) => !listed.has(f))
      .map((f) => about(f, `is marked as pure, but isn't in ${relative(root, config)}`)),
    ...files
      .filter((f) => !marked.has(f))
      .map((f) => about(f, `is listed as pure, but has no comment \`${MARK}\``)),
    ...said,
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

if (import.meta.main) {
  // The repo, or the folder given (pure.test.ts).
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, '../..'));
  const found = impurities(resolve(root, 'packages/host/tsconfig.pure.json'), root);
  for (const { file, line, message } of found) console.error(`${file}(${line}): ${message}`);
  if (found.length > 0) {
    console.error(`pure modules: ${found.length} problem(s) (packages/host/tsconfig.pure.json)`);
    process.exitCode = 1;
  }
}
