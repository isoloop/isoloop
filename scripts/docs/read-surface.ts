// What the published `.d.ts` exports, for the API check: read here with
// TypeScript's API, compared in scripts/ci/api-surface.ts. It opens the
// declarations as read-api.ts does. Its tests are in read-surface.test.ts,
// read-api.test.ts and scripts/ci/api-surface.test.ts.
import {
  isArrayBindingPattern,
  isBindingElement,
  isExportAssignment,
  isExportDeclaration,
  isExportSpecifier,
  isIdentifier,
  isModuleDeclaration,
  isNamedExports,
  isNamespaceExportDeclaration,
  isObjectBindingPattern,
  isParameterDeclaration,
  isQualifiedName,
  isSourceFile,
  isStringLiteral,
  isVariableDeclarationList,
  type ExportDeclaration,
  type Node,
} from 'typescript/ast';
import { SymbolFlags, type Checker, type Program, type Symbol } from 'typescript/sync';
import {
  fileOf,
  fileText,
  keyOf,
  packageDir,
  withoutBundlerSuffixes,
  withProgram,
  type EntryFile,
  type Place,
} from './read-api.ts';

/** One declaration an export reaches. Two mean the same when `sameDecl` says so. */
export type SurfaceDecl = {
  /**
   * Its text, with each name of one of the package's own declarations replaced
   * by the number of the declaration it means (`#1`), and each name from
   * elsewhere by `«»`. Files, chunks and private names don't show in it.
   */
  text: string;
  /**
   * What each `«»` means, in order: the public names of that declaration, as
   * `entry: name`, or its one name where no entry point read exports it.
   */
  outside: readonly (readonly string[])[];
  /** Its text as written, for a report. */
  shown: string;
};

/**
 * Whether two declarations mean the same. A name from elsewhere does when both
 * sides know it by one public name: another export of that package, or a
 * second name for it there, isn't a change here.
 */
export const sameDecl = (a: SurfaceDecl, b: SurfaceDecl): boolean =>
  a.text === b.text &&
  a.outside.length === b.outside.length &&
  a.outside.every((names, i) => names.some((n) => b.outside[i]?.includes(n)));

/**
 * One export of one entry point: its declaration, then every declaration of its
 * own package that one reaches. A statement that declares a module or a global
 * instead of exporting counts as an export named `AMBIENT`.
 */
export type SurfaceExport = { entry: string; name: string; decls: readonly SurfaceDecl[] };

/** What the entry points export, and why that may be incomplete: the errors TypeScript finds in the declarations. */
export type Surface = { exports: readonly SurfaceExport[]; errors: readonly string[] };

/** The name `readSurface` gives a statement that exports nothing. No export can have it. */
export const AMBIENT = 'ambient declarations';

/** The flags of a symbol a declaration file can name: not a type parameter, a property or an enum member. */
const DECLARED =
  SymbolFlags.Interface |
  SymbolFlags.TypeAlias |
  SymbolFlags.Class |
  SymbolFlags.Function |
  SymbolFlags.Enum |
  SymbolFlags.Variable |
  SymbolFlags.Namespace;

/** Strings (kept as they are), comments (dropped), words, spaces, and any other character. */
const TOKEN =
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*|[\w$#]+|\s+|[\s\S]/g;

/** Declaration text without comments, formatting, `export`, `default` or `declare`, a list's last separator, or a chunk's hash in a path. After a template literal with `${` it's as written: TOKEN can't tell where such a literal ends. */
export function plainText(text: string): string {
  let out = '';
  let asWritten = false;
  for (const [token, string] of text.matchAll(TOKEN)) {
    asWritten ||= /^`[\s\S]*\$\{/.test(token);
    if (asWritten) out += token;
    else if (string !== undefined) {
      // tsdown names shared chunks `name-<8 char hash>`: the hash isn't API.
      out += string.replace(/^(['"]\.{1,2}\/.*)-[\w-]{8}(\.[mc]?js['"])$/, '$1$2');
    } else if (!/^(?:\/[*/]|\s)/.test(token)) {
      if (/[})\]]/.test(token)) out = out.replace(/[,;]$/, '');
      out += /[\w$#]$/.test(out) && /^[\w$#]/.test(token) ? ` ${token}` : token;
    }
  }
  return out.replace(/^(?:export )?(?:default )?(?:declare )?/, '').replace(/;$/, '');
}

/** Whether a declaration or a member has the tag `@internal`. */
const isInternal = (n: Node): boolean =>
  (n.jsDoc ?? []).some((d) => (d.tags ?? []).some((t) => t.tagName.text === 'internal'));

/** Whether a node is part of a name that is taken apart, as in `{ a, b }`. */
const isBinding = (n: Node): boolean =>
  isBindingElement(n) || isObjectBindingPattern(n) || isArrayBindingPattern(n);

/** Whether a declaration is a parameter, or a name in one that is taken apart: the function's text has all there is to it. */
const isParameter = (n: Node): boolean =>
  isParameterDeclaration(n) || (isBinding(n) && isParameter(n.parent));

/** Whether a node is the `a` in `{ a }`, whose name is a property's as well. */
const isShorthand = (n: Node): boolean =>
  isBindingElement(n) &&
  isObjectBindingPattern(n.parent) &&
  n.propertyName === undefined &&
  n.dotDotDotToken === undefined;

/** `n`'s statement: a variable's is the whole `declare const …`. */
const statementOf = (n: Node): Node =>
  isBinding(n)
    ? statementOf(n.parent)
    : !isSourceFile(n) && isVariableDeclarationList(n.parent)
      ? n.parent.parent
      : n;

/** A declaration's node and its file. */
type Placed = { node: Node; path: string };

/** A symbol's declarations. */
const placed = (s: Symbol): Placed[] =>
  s.declarations.map((d) => {
    const node = d.resolve();
    if (!node) throw new Error(`readSurface: can't read a declaration of ${s.name} in ${d.path}`);
    return { node, path: fileOf(d) };
  });

/** The declarations that aren't `@internal`: an overload can be, on its own. */
const publicOf = (decls: readonly Placed[]): Placed[] =>
  decls.filter((d) => !isInternal(statementOf(d.node)));

/** What to read of a symbol an export leads to: an `@internal` one too, since the export shows it. */
const reached = (s: Symbol): Placed[] => {
  const all = placed(s);
  const open = publicOf(all);
  return open.length > 0 ? open : all;
};

/** A change to a declaration's text: `[from, to, replacement]`. */
type Edit = readonly [number, number, string];

/** The text of `n` after its doc comment, with `edits` made. They are in the order of the text. */
function edited(n: Node, text: string, edits: readonly Edit[]): string {
  let at = n.jsDoc?.at(-1)?.end ?? n.pos;
  let out = '';
  for (const [from, to, by] of edits) {
    out += text.slice(at, from) + by;
    at = to;
  }
  return plainText(out + text.slice(at, n.end));
}

/** Where a member left out ends: after its comma, which isn't part of an enum's member. */
const endOf = (n: Node, text: string): number =>
  n.end + (/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*,/.exec(text.slice(n.end))?.[0].length ?? 0);

/** One name of a module or a namespace. `typeOnly`: a class or another value, exported as a type only. */
type Exported = { name: string; sym: Symbol; typeOnly: boolean };

/** Follows names through the exports of modules. */
type Names = {
  checker: Checker;
  /** The declaration's symbol, for one that may be an alias. */
  target: (s: Symbol) => Symbol;
  exportsOf: (module: Symbol) => Exported[];
  exported: (s: Symbol, name?: string) => Exported;
};

function namesIn(checker: Checker, target: (s: Symbol) => Symbol): Names {
  const isValue = (s: Symbol): boolean =>
    (checker.getSymbolFlags(s, true) & SymbolFlags.Value) !== 0;
  /** The names a module exports as values. TypeScript doesn't say it of one that comes through `export type *`. */
  const valuesOf = (module: Symbol, seen = new Set<string>()): Set<string> => {
    const key = keyOf(module) ?? '';
    if (seen.has(key)) return new Set();
    seen.add(key);
    const own = [...module.getExports().values()];
    const out = new Set<string>();
    for (const { node } of placed(module))
      for (const st of isSourceFile(node) ? node.statements : []) {
        if (!isExportDeclaration(st) || st.exportClause || st.isTypeOnly) continue;
        const from = st.moduleSpecifier && checker.getSymbolAtLocation(st.moduleSpecifier);
        for (const name of from ? valuesOf(from, seen) : []) out.add(name);
      }
    for (const s of own) out.delete(s.name);
    for (const s of own) if (isValue(s)) out.add(s.name);
    return out;
  };
  const exported = (s: Symbol, name = s.name, value = isValue(s)): Exported => {
    const sym = target(s);
    return { name, sym, typeOnly: !value && (sym.flags & SymbolFlags.Value) !== 0 };
  };
  const exportsOf = (module: Symbol): Exported[] => {
    const values = valuesOf(module);
    return checker.getExportsOfModule(module).map((e) => exported(e, e.name, values.has(e.name)));
  };
  return { checker, target, exportsOf, exported };
}

/** A path in its package: `react/index.d.ts` under `node_modules`, else the package's folder. */
const placeOf = (path: string): string => {
  const npm = path.split('/node_modules/');
  return npm.length > 1 ? (npm.at(-1) ?? path) : (packageDir(path).split('/').at(-2) ?? path);
};

/** An export and the declaration it means. */
type Found = Exported & { entry: string; key: string; dir: string };

/** How a declaration from another package is written: `SurfaceDecl.outside`. */
function externalNames(
  all: readonly Found[],
  modules: ReadonlyMap<string, string[]>,
  checker: Checker,
): (s: Symbol) => string[] {
  const names = new Map(modules);
  // A package that passes on another's declaration may give it a name of its own.
  for (const e of all.filter((x) => x.key.startsWith(x.dir)))
    names.set(e.key, [...(names.get(e.key) ?? []), `${e.entry}: ${e.name}`]);
  return (s) => {
    const key = keyOf(s) ?? '';
    // A module's own name is its path, so one that is no entry point goes by `*`.
    const name = withoutBundlerSuffixes(checker.getFullyQualifiedName(s)).replace(
      /^"[^"]*"\.?/,
      '',
    );
    // A global another package adds to, such as `ReadableStream`, is still TypeScript's.
    if (s.declarations.some((d) => /\/lib\.[\w.]*d\.ts$/.test(d.path))) return [`lib: ${name}`];
    return names.get(key) ?? [`${placeOf(key.slice(0, key.lastIndexOf('#')))}: ${name || '*'}`];
  };
}

/** A statement that declares something for the whole program, such as `declare module '…'`. */
type Ambient = Placed & { entry: string; dir: string };

/** Whether a module's statement declares a global or another module. */
const augments = (n: Node): boolean =>
  isNamespaceExportDeclaration(n) ||
  (isModuleDeclaration(n) && (isStringLiteral(n.name) || n.name.text === 'global'));

/** The file at `path` and those of its package it imports, directly or not. */
function importedBy(path: string, program: Program, seen = new Set<string>()): Set<string> {
  const sf = program.getSourceFile(path);
  if (!sf || seen.has(sf.fileName)) return seen;
  seen.add(sf.fileName);
  for (const n of sf.imports) {
    const to = isStringLiteral(n) && program.getResolvedModuleFromModuleSpecifier(n, path);
    if (to && packageDir(to.resolvedFileName) === packageDir(path))
      importedBy(to.resolvedFileName, program, seen);
  }
  return seen;
}

/** The packages' own files, chunks included, each with the entry points that import it, or its package's first one when none does. */
function ownFiles(
  files: readonly EntryFile[],
  program: Program,
): { path: string; entries: string[] }[] {
  const imported = files.map((f) => ({ ...f, paths: importedBy(f.file, program) }));
  return program.getSourceFileNames().flatMap((path) => {
    const by = imported.filter((f) => f.paths.has(path));
    const first = imported.find((f) => packageDir(f.file) === packageDir(path));
    const entries = (by.length > 0 || !first ? by : [first]).map((f) => f.entry);
    return entries.length > 0 ? [{ path, entries }] : [];
  });
}

/** What the packages' files declare without exporting it: all of a file that isn't a module, and a module's `declare global` and `declare module '…'`. */
function ambientOf(
  files: ReturnType<typeof ownFiles>,
  program: Program,
  checker: Checker,
): Ambient[] {
  return files.flatMap(({ path, entries }) => {
    const sf = program.getSourceFile(path);
    if (!sf) throw new Error(`readSurface: ${path} isn't in the program`);
    const module = checker.getSymbolAtLocation(sf) !== undefined;
    return sf.statements
      .filter((node) => !isInternal(node) && (!module || augments(node)))
      .flatMap((node) => entries.map((entry) => ({ entry, dir: packageDir(path), node, path })));
  });
}

/**
 * A tag that can stop TypeScript from reporting errors, anywhere in a file's
 * text. A string that contains one counts on purpose: telling strings from
 * comments takes a parser, and a tag missed would hide a change.
 */
const HIDES_ERRORS = /@ts-(?:ignore|expect-error|nocheck)/i;

/** TypeScript's errors in a file. A type it can't find is an `any`, which compares equal to any other. */
function errorsIn(path: string, program: Program): string[] {
  const found = [...program.getSyntacticDiagnostics(path), ...program.getSemanticDiagnostics(path)];
  const texts = found.map((d) => d.text);
  if (HIDES_ERRORS.test(fileText(path)))
    texts.push('a `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` in it can hide its errors');
  const dir = packageDir(path);
  const at = dir.lastIndexOf('/', dir.length - 2) + 1;
  return texts.map((t) => `${path.slice(at)}: ${t}`);
}

/**
 * Reads what each entry point exports, for the API check. Names are followed to
 * the declarations they mean, so a declaration that moves to another file reads
 * the same, and one that starts to mean a different type of the same name
 * doesn't. `@internal` exports and members are left out. A declaration marked
 * `@internal` is still read when an export's type leads to it, without its
 * `@internal` members: whoever has the export has those too.
 */
export function readSurface(files: readonly EntryFile[], ...place: Place): Surface {
  return withProgram(files, place, (program, checker, target) => {
    const names = namesIn(checker, target);
    const own = ownFiles(files, program);
    const errors = own.flatMap(({ path }) => errorsIn(path, program));
    const found: Found[] = [];
    const modules = new Map<string, string[]>();
    for (const { entry, file } of files) {
      const sf = program.getSourceFile(file);
      if (!sf) {
        errors.push(`${entry}: ${file.slice(packageDir(file).length)} isn't there`);
        continue;
      }
      const module = checker.getSymbolAtLocation(sf);
      if (sf.statements.some((st) => isExportAssignment(st) && st.isExportEquals))
        errors.push(`${entry}: \`export =\` isn't compared`);
      const at = module && keyOf(module);
      if (at) modules.set(at, [...(modules.get(at) ?? []), entry]);
      for (const e of module ? names.exportsOf(module) : []) {
        const key = keyOf(e.sym);
        if (key === undefined) errors.push(`${entry}: ${e.name} can't be resolved`);
        else if (publicOf(placed(e.sym)).length > 0)
          found.push({ ...e, entry, key, dir: packageDir(file) });
      }
    }
    const read = reader(names, externalNames(found, modules, checker));
    const ambient = ambientOf(own, program, checker);
    return {
      exports: [
        ...found.map((e) => ({ entry: e.entry, name: e.name, decls: read.exported(e.dir, e) })),
        ...ambient.map((a) => ({ entry: a.entry, name: AMBIENT, decls: read.ambient(a.dir, a) })),
      ],
      errors,
    };
  });
}

const TYPE_ONLY: SurfaceDecl = {
  text: 'type only',
  outside: [],
  shown: '(exported as a type only)',
};

/** Reads the declarations reached from one, numbered in the order they are met. */
function reader(names: Names, external: (s: Symbol) => string[]) {
  return {
    exported(dir: string, { sym, typeOnly }: Exported): SurfaceDecl[] {
      const own = keyOf(sym)?.startsWith(dir);
      // Another package's declaration, passed on: which one it is, is all there is to compare.
      const passed = own ? [] : [external(sym)];
      const decls = own
        ? walk(names, external, dir, sym)
        : [{ text: '«»', outside: passed, shown: passed.join() }];
      return typeOnly ? [TYPE_ONLY, ...decls] : decls;
    },
    ambient: (dir: string, start: Placed): SurfaceDecl[] => walk(names, external, dir, start),
  };
}

function walk(
  names: Names,
  external: (s: Symbol) => string[],
  dir: string,
  start: Symbol | Placed,
): SurfaceDecl[] {
  const ids = new Map<string, string>();
  const queue: Symbol[] = [];
  let outside: string[][] = [];
  const label = (s: Symbol): string => {
    const key = keyOf(s);
    if (!key?.startsWith(dir)) {
      outside.push(external(s));
      return '«»';
    }
    const id = ids.get(key) ?? `#${ids.size}`;
    if (!ids.has(key)) queue.push(s);
    ids.set(key, id);
    return id;
  };
  /** A list of names, in one order and without `type`, unless that hides a value. */
  const list = (exports: readonly Exported[]): string => {
    const open = exports.filter((e) => keyOf(e.sym) && publicOf(placed(e.sym)).length > 0);
    open.sort((a, b) => (a.name < b.name ? -1 : 1));
    return open.map((e) => `${e.name}${e.typeOnly ? ' type' : ''}:${label(e.sym)}`).join();
  };
  const read = ({ node, path }: Placed, ambient = false): SurfaceDecl => {
    outside = [];
    if (isSourceFile(node)) {
      // `export * as name` of a file: what it exports, not how.
      const module = names.checker.getSymbolAtLocation(node);
      const exports = module ? names.exportsOf(module) : [];
      const shown = `a module of ${exports.map((e) => e.name).join(', ')}`;
      return { text: `module{${list(exports)}}`, outside, shown };
    }
    const text = fileText(path);
    const statement = statementOf(node);
    const dropped: Edit[] = [];
    const all: Edit[] = [];
    const drop = (n: Node): undefined => {
      const edit: Edit = [n.pos, endOf(n, text), ''];
      dropped.push(edit);
      all.push(edit);
      return undefined;
    };
    const visit = (n: Node): undefined => {
      if (n !== statement && n !== node && isInternal(n)) return drop(n);
      const local = isExportDeclaration(n) ? localNames(n, names) : undefined;
      if (local) return void all.push([n.pos, n.end, `export{${list(local)}}`]);
      const s = isIdentifier(n) ? declaredBy(n, node, names, ambient) : undefined;
      if (s && isIdentifier(n)) {
        // `export { A } from '…'` in a module names the module's member too.
        const as = isExportSpecifier(n.parent) && n.parent.name === n ? ` as ${n.text}` : '';
        // `{ a }` names a property too, as `{ a: a }` does.
        const property = isShorthand(n.parent) ? `${n.text}:` : '';
        all.push([n.end - n.text.length, n.end, `${property}${label(s)}${as}`]);
      }
      n.forEachChild(visit);
      return undefined;
    };
    visit(statement);
    return {
      text: edited(statement, text, all),
      outside,
      shown: withoutBundlerSuffixes(edited(statement, text, dropped)),
    };
  };
  const out: SurfaceDecl[] = [];
  if ('node' in start) out.push(read(start, true));
  else label(start);
  for (let s = queue.shift(); s; s = queue.shift()) out.push(...reached(s).map((d) => read(d)));
  return out;
}

/** The names in an `export { … }` without a module, as a namespace has. */
function localNames(n: ExportDeclaration, names: Names): Exported[] | undefined {
  if (n.moduleSpecifier || !n.exportClause || !isNamedExports(n.exportClause)) return undefined;
  return n.exportClause.elements.flatMap((el) => {
    const s = names.checker.getSymbolAtLocation(el.name);
    return s ? [names.exported(s, el.name.text)] : [];
  });
}

/**
 * The declaration an identifier in `node` means, unless it names a member, a
 * type parameter or a parameter, or a module before a dot. `ambient`: `node`'s
 * own name is one an app can use, so it stays as well.
 */
function declaredBy(
  n: Node,
  node: Node,
  { checker, target }: Names,
  ambient: boolean,
): Symbol | undefined {
  const parent = n.parent;
  const isName = 'name' in parent && parent.name === n && (ambient || parent !== node);
  if (isName && !(isExportSpecifier(parent) && parent.propertyName === undefined)) return undefined;
  const found = checker.getSymbolAtLocation(n);
  const s = found && target(found);
  if (!s || !(s.flags & DECLARED)) return undefined;
  const first = s.declarations[0]?.resolve();
  if (!first || isParameter(first)) return undefined;
  return isSourceFile(first) && isQualifiedName(parent) && parent.left === n ? undefined : s;
}
