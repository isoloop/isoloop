// What the published `.d.ts` exports, for the docs scripts (M4c, decision 32)
// and for the API check (`readSurface`, compared in scripts/ci/api-surface.ts).
// This file is the only one that imports TypeScript's API (`typescript/sync`,
// `typescript/ast`): `readApi` is our own seam over it, so a change of reader
// changes this file and nothing else. Its conformance suite is
// read-api.test.ts. The one exception is scripts/pure/read-pure.ts, which does
// the same for source files.
import {
  isClassDeclaration,
  isExportSpecifier,
  isExpressionWithTypeArguments,
  isIdentifier,
  isInterfaceDeclaration,
  isModuleDeclaration,
  isParameterDeclaration,
  isPrivateIdentifier,
  isQualifiedName,
  isSourceFile,
  isStringLiteral,
  isTypeAliasDeclaration,
  isTypeLiteralNode,
  isTypeQueryNode,
  isTypeReferenceNode,
  isVariableDeclarationList,
  type Node,
} from 'typescript/ast';
import { readFileSync } from 'node:fs';
import {
  API,
  ModuleKind,
  ModuleResolutionKind,
  SignatureKind,
  SymbolFlags,
  type Checker,
  type Program,
  type Symbol,
} from 'typescript/sync';

/** One entry point to read: its import specifier and its `.d.ts`. */
export type EntryFile = { entry: string; file: string };

export type ExportKind =
  | 'function'
  | 'const'
  | 'class'
  | 'enum'
  | 'namespace'
  | 'interface'
  | 'type';

/** One exported name of one entry point. */
export type ApiExport = {
  name: string;
  kind: ExportKind;
  /** The declaration it resolves to, the same for every re-export of it (decision 33). */
  key: string;
  /** The entry point that owns the declaration (decision 33). */
  home: string;
  /** Whether the home entry point's own package declares it, not a package that isn't read (such as `@isoloop/protocol`). */
  owned: boolean;
  tags: readonly { name: string; text: string }[];
  /** Whether the declaration has a doc comment. */
  documented: boolean;
  /** Its declarations as the `.d.ts` has them (several for an overloaded function). */
  decls: readonly ApiDecl[];
};

/** One declaration's source, for the reference (decision 27). */
export type ApiDecl = {
  /** The declaration's text, without its doc comment. */
  text: string;
  /** Its doc comment, `/** … *\/` included, or `''`. */
  doc: string;
  /** For an interface, a class or a type alias of an object type: its named members, in order. */
  members: readonly ApiMember[];
};

/** A named member of an interface, a class or an object type. */
export type ApiMember = { name: string; text: string; doc: string };

export type ApiModel = {
  /** Each entry point's exports, `@internal` ones left out, in the order given. */
  entries: ReadonlyMap<string, readonly ApiExport[]>;
  /**
   * For each declaration reached from an export: the declarations its own text
   * names (parameter, return and field types, heritage, `typeof`). Keys are
   * `ApiExport.key`s; declarations that aren't exported appear too.
   */
  refs: ReadonlyMap<string, readonly string[]>;
};

/** The kind of a symbol's flags; a value merged with a type counts as the value. */
export function kindOf(flags: number): ExportKind {
  if (flags & SymbolFlags.Function) return 'function';
  if (flags & SymbolFlags.Class) return 'class';
  if (flags & SymbolFlags.Enum) return 'enum';
  if (flags & SymbolFlags.Variable) return 'const';
  if (flags & SymbolFlags.Interface) return 'interface';
  if (flags & SymbolFlags.TypeAlias) return 'type';
  return 'namespace';
}

/** Whether exports of this kind count as covered when a covered export refers to them (decision 41). */
export const isTypeKind = (k: ExportKind): boolean => k === 'interface' || k === 'type';

/** The name of a declaration's file. Its `path` is that in lower case where file names ignore case, as on a Mac. */
const fileOf = (d: Symbol['declarations'][number]): string =>
  d.resolve()?.getSourceFile().fileName ?? d.path;

/** The declaration a symbol stands for: its first declaration, as `file#index`. */
const keyOf = (s: Symbol): string | undefined => {
  const d = s.declarations[0];
  return d ? `${fileOf(d)}#${d.index}` : undefined;
};

/** The package folder (`…/packages/host/`) of a `dist/*.d.ts` file. */
const packageDir = (file: string): string => {
  const at = file.lastIndexOf('/dist/');
  return at < 0 ? file.slice(0, file.lastIndexOf('/') + 1) : file.slice(0, at + 1);
};

/** The name a type position refers to: `A` in `A<T>`, `C` in `A.B.C`, `X` in `typeof X`. */
function referencedName(n: Node): Node | undefined {
  const name = isTypeReferenceNode(n)
    ? n.typeName
    : isTypeQueryNode(n)
      ? n.exprName
      : isExpressionWithTypeArguments(n)
        ? n.expression
        : undefined;
  return name && isQualifiedName(name) ? name.right : name;
}

/**
 * Reads the exports of each entry point. A declaration's home is the first
 * entry point of its own package that exports it, or else (a type from a
 * package that isn't read, such as `@isoloop/protocol`) the first entry point
 * that exports it, in the order given.
 */
export function readApi(files: readonly EntryFile[], ...place: Place): ApiModel {
  return withProgram(files, place, (program, checker, target) => {
    const raw: { entry: string; name: string; sym: Symbol; key: string }[] = [];
    const exporters = new Map<string, string[]>();
    for (const f of files) {
      const sf = program.getSourceFile(f.file);
      if (!sf) throw new Error(`readApi: ${f.file} isn't in the program`);
      const mod = checker.getSymbolAtLocation(sf);
      if (!mod) continue; // a .d.ts that exports nothing
      for (const e of checker.getExportsOfModule(mod)) {
        const t = target(e);
        const key = keyOf(t);
        if (!key) continue;
        if (checker.getJsDocTagsOfSymbol(t).some((x) => x.name === 'internal')) continue;
        raw.push({ entry: f.entry, name: e.name, sym: t, key });
        exporters.set(key, [...(exporters.get(key) ?? []), f.entry]);
      }
    }
    const dirOf = new Map(files.map((f) => [f.entry, packageDir(f.file)]));
    const homeOf = (key: string): string => {
      const by = exporters.get(key) ?? [];
      return by.find((e) => key.startsWith(dirOf.get(e) ?? '\0')) ?? by[0] ?? '';
    };

    const ownedBy = (key: string, home: string): boolean => key.startsWith(dirOf.get(home) ?? '\0');

    const entries = new Map<string, ApiExport[]>(files.map((f) => [f.entry, []]));
    for (const r of raw) {
      entries.get(r.entry)?.push({
        name: r.name,
        kind: kindOf(r.sym.flags),
        key: r.key,
        home: homeOf(r.key),
        owned: ownedBy(r.key, homeOf(r.key)),
        tags: checker
          .getJsDocTagsOfSymbol(r.sym)
          .map((t) => ({ name: t.name, text: t.text ?? '' })),
        documented: checker.getDocumentationCommentOfSymbol(r.sym).trim() !== '',
        decls: r.sym.declarations.flatMap((d) => {
          const decl = declOf(d.resolve(), fileOf(d));
          return decl ? [decl] : [];
        }),
      });
    }
    const syms = raw.map((r) => r.sym);
    return { entries, refs: references(checker, target, syms, exporters, files) };
  });
}

/** Where to read. The system says whether file names there ignore case, unless it's given (read-api.test.ts). */
type Place = [cwd: string, useCaseSensitiveFileNames?: boolean];

/** Opens one program over the entry points, runs `read`, and closes it. */
function withProgram<T>(
  files: readonly EntryFile[],
  [cwd, useCaseSensitiveFileNames]: Place,
  read: (program: Program, checker: Checker, target: (s: Symbol) => Symbol) => T,
): T {
  const api = new API({ cwd, useCaseSensitiveFileNames });
  try {
    const program = api.createProgram(
      files.map((f) => f.file),
      {
        module: ModuleKind.NodeNext,
        moduleResolution: ModuleResolutionKind.NodeNext,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
      },
    );
    const checker = program.getProject().checker;
    const target = (s: Symbol): Symbol =>
      s.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
    return read(program, checker, target);
  } finally {
    api.close();
  }
}

const texts = new Map<string, string>();
const fileText = (path: string): string => {
  let t = texts.get(path);
  if (t === undefined) {
    t = readFileSync(path, 'utf8');
    texts.set(path, t);
  }
  return t;
};

/**
 * A declaration's text without the bundler's name suffixes: the `.d.ts` bundler
 * writes `import { HostApi as HostApi$1 }` when two modules use one name, and
 * the suffix has no meaning to a reader.
 */
export const withoutBundlerSuffixes = (text: string): string =>
  text.replace(/(?<![\w$])([A-Za-z_]\w*)\$\d+(?![\w$])/g, '$1');

/** The text and the doc comment of `n`: from after its last doc comment (or its start) to its end. */
function span(n: Node, text: string): { text: string; doc: string } {
  const doc = n.jsDoc?.at(-1);
  const from = doc ? doc.end : n.pos;
  return {
    text: withoutBundlerSuffixes(text.slice(from, n.end).trim()),
    doc: doc ? text.slice(text.indexOf('/**', doc.pos), doc.end).trim() : '',
  };
}

/** The members of an interface, a class or a type alias of an object type. */
function membersOf(n: Node): readonly Node[] {
  if (isInterfaceDeclaration(n) || isClassDeclaration(n)) return n.members;
  if (isTypeAliasDeclaration(n) && isTypeLiteralNode(n.type)) return n.type.members;
  return [];
}

const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && 'kind' in v && typeof v.kind === 'number';

/** A member's name, when it has a plain one (not a computed one, nor a call or index signature). */
function nameOf(m: Node): string | undefined {
  const name = 'name' in m ? m.name : undefined;
  if (!isNode(name)) return undefined;
  return isIdentifier(name) || isStringLiteral(name) || isPrivateIdentifier(name)
    ? name.text
    : undefined;
}

/** A declaration's text, doc comment and members. A variable's are its statement's (`declare const …`). */
function declOf(n: Node | undefined, path: string): ApiDecl | undefined {
  if (!n) return undefined;
  const text = fileText(path);
  const statement = isVariableDeclarationList(n.parent) ? n.parent.parent : n;
  return {
    ...span(statement, text),
    members: membersOf(n).flatMap((m) => {
      const name = nameOf(m);
      return name === undefined ? [] : [{ name, ...span(m, text) }];
    }),
  };
}

/** A doc comment: its text, without tags, and its tags. */
export type DocComment = {
  doc: string;
  tags: readonly { name: string; text: string }[];
};

/** One signature: its parameters' names and whether it returns a value. */
export type DocSignature = { params: readonly string[]; returns: boolean };

/**
 * One exported declaration's TSDoc, for docs:check item 7 (M4c, decision 30).
 * Each declaration appears once, under its home entry point.
 */
export type DocExport = DocComment & {
  entry: string;
  name: string;
  kind: ExportKind;
  /** Call signatures (a function, a callable const); a class has none here. */
  signatures: readonly DocSignature[];
  /**
   * The properties of an interface, a type alias's object type or a class's
   * instances, declared in the packages read. `key` identifies the property's
   * declaration, so a field shared through `extends` is the same field.
   */
  members: readonly (DocComment & { name: string; key: string })[];
};

const VOID = new Set(['void', 'undefined', 'never', 'Promise<void>', 'Promise<undefined>']);

/** Reads the TSDoc of every exported declaration, `@internal` ones left out. */
export function readDocs(files: readonly EntryFile[], ...place: Place): DocExport[] {
  return withProgram(files, place, (program, checker, target) => {
    const dirs = files.map((f) => packageDir(f.file));
    const comment = (s: Symbol): DocComment => ({
      doc: checker.getDocumentationCommentOfSymbol(s).trim(),
      tags: checker.getJsDocTagsOfSymbol(s).map((t) => ({ name: t.name, text: t.text ?? '' })),
    });
    const seen = new Set<string>();
    const out: DocExport[] = [];
    for (const f of files) {
      const sf = program.getSourceFile(f.file);
      if (!sf) throw new Error(`readDocs: ${f.file} isn't in the program`);
      const mod = checker.getSymbolAtLocation(sf);
      if (!mod) continue;
      const own = packageDir(f.file);
      for (const e of checker.getExportsOfModule(mod)) {
        const t = target(e);
        const key = keyOf(t);
        if (!key || seen.has(key)) continue;
        // A re-export is documented where it's declared, in its own package.
        if (!key.startsWith(own) && dirs.some((d) => key.startsWith(d))) continue;
        const c = comment(t);
        if (c.tags.some((x) => x.name === 'internal')) continue;
        seen.add(key);
        const kind = kindOf(t.flags);
        const signatures =
          kind === 'function' || kind === 'const'
            ? checker
                .getSignaturesOfType(checker.getTypeOfSymbol(t), SignatureKind.Call)
                .map((sig) => ({
                  params: sig.getParameters().map((p) => p.name),
                  returns: !VOID.has(checker.typeToString(checker.getReturnTypeOfSignature(sig))),
                }))
            : [];
        const members =
          kind === 'interface' || kind === 'type' || kind === 'class'
            ? checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(t)).flatMap((p) => {
                const k = keyOf(p);
                return k && dirs.some((d) => k.startsWith(d))
                  ? [{ name: p.name, key: k, ...comment(p) }]
                  : [];
              })
            : [];
        out.push({ entry: f.entry, name: e.name, kind, ...c, signatures, members });
      }
    }
    return out;
  });
}

/** The references graph, from every exported declaration outwards, within the packages read. */
function references(
  checker: Checker,
  target: (s: Symbol) => Symbol,
  from: readonly Symbol[],
  exporters: ReadonlyMap<string, readonly string[]>,
  files: readonly EntryFile[],
): Map<string, string[]> {
  const dirs = files.map((f) => packageDir(f.file));
  const ours = (key: string): boolean => exporters.has(key) || dirs.some((d) => key.startsWith(d));
  const refs = new Map<string, string[]>();
  const queue = [...from];
  for (let s = queue.pop(); s; s = queue.pop()) {
    const key = keyOf(s);
    if (!key || refs.has(key)) continue;
    const out = new Set<string>();
    refs.set(key, []);
    const visit = (n: Node): undefined => {
      const name = referencedName(n);
      const hit = name ? checker.getSymbolAtLocation(name) : undefined;
      if (hit) {
        const t = target(hit);
        const k = keyOf(t);
        if (k && k !== key && ours(k)) {
          out.add(k);
          queue.push(t);
        }
      }
      n.forEachChild(visit);
      return undefined;
    };
    for (const d of s.declarations) {
      const node = d.resolve();
      if (node) visit(node);
    }
    refs.set(key, [...out]);
  }
  return refs;
}

/** One declaration an export reaches. */
export type SurfaceDecl = {
  /**
   * Its text, with each name of one of the package's own declarations replaced
   * by the number of the declaration it means (`#1`), and each name from
   * elsewhere by where it comes from (`«lib:Report»`). Two of these are equal
   * only when they mean the same, whatever files, chunks and private names are
   * called.
   */
  text: string;
  /** Its text as written, for a report. */
  shown: string;
};

/**
 * One export of one entry point: its declaration, then every declaration of its
 * own package that one reaches. A statement that declares a module or a global
 * instead of exporting counts as an export named `AMBIENT`.
 */
export type SurfaceExport = { entry: string; name: string; decls: readonly SurfaceDecl[] };

/** The name `readSurface` gives a statement that exports nothing. */
export const AMBIENT = 'declarations';

/** The flags of a symbol a declaration file can name: not a type parameter, a property or an enum member. */
const DECLARED =
  SymbolFlags.Interface |
  SymbolFlags.TypeAlias |
  SymbolFlags.Class |
  SymbolFlags.Function |
  SymbolFlags.Enum |
  SymbolFlags.Variable |
  SymbolFlags.Namespace;

/** Strings (kept as they are), comments (dropped), labels, words, spaces, and any other character. */
const TOKEN =
  /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*|«[^»]*»|[\w$#]+|\s+|[\s\S]/g;

/** Declaration text without comments, formatting, `export` or `declare`, or a chunk's hash in a path. */
export function plainText(text: string): string {
  let out = '';
  for (const [token, string] of text.matchAll(TOKEN)) {
    if (string !== undefined) {
      // tsdown names shared chunks `name-<8 char hash>`: the hash isn't API.
      out += string.replace(/^(['"]\.{1,2}\/.*)-[\w-]{8}(\.[mc]?js['"])$/, '$1$2');
    } else if (!/^(?:\/[*/]|\s)/.test(token)) {
      out += /[\w$#]$/.test(out) && /^[\w$#]/.test(token) ? ` ${token}` : token;
    }
  }
  return out.replace(/^(?:export )?(?:declare )?/, '').replace(/;$/, '');
}

/** Whether a declaration or a member has the tag `@internal`. */
const isInternal = (n: Node): boolean =>
  (n.jsDoc ?? []).some((d) => (d.tags ?? []).some((t) => t.tagName.text === 'internal'));

/** `n`'s statement: a variable's is the whole `declare const …`. */
const statementOf = (n: Node): Node =>
  !isSourceFile(n) && isVariableDeclarationList(n.parent) ? n.parent.parent : n;

/** A declaration's node and its file. */
type Placed = { node: Node; path: string };

/** A symbol's declarations. */
const placed = (s: Symbol): Placed[] =>
  s.declarations.flatMap((d) => {
    const node = d.resolve();
    return node ? [{ node, path: fileOf(d) }] : [];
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

/** The package a file belongs to: `lib` for TypeScript's own, else its folder or npm name. */
function packageOf(path: string): string {
  if (/\/lib\.[\w.]*d\.ts$/.test(path)) return 'lib';
  const npm = path.split('/node_modules/').at(-1) ?? path;
  if (npm !== path) return npm.split('/', npm.startsWith('@') ? 2 : 1).join('/');
  return packageDir(path).split('/').at(-2) ?? path;
}

/** `package:name`, for a declaration's key and the name it goes by. */
const labelOf = (key: string, name: string): string =>
  `${packageOf(key.slice(0, key.lastIndexOf('#')))}:${name}`;

/** An export and the declaration it means. */
type Found = { entry: string; name: string; key: string; dir: string; sym: Symbol };

/**
 * How a declaration from another package is written: its package and the name
 * that exports it, with the entry point when the package exports two
 * declarations by that name.
 */
function externalNames(all: readonly Found[]): (s: Symbol) => string {
  // A package that passes on another's declaration may give it a name of its own.
  const exports = all.filter((e) => e.key.startsWith(e.dir));
  const keys = new Map<string, Set<string>>();
  for (const e of exports) {
    const label = labelOf(e.key, e.name);
    keys.set(label, (keys.get(label) ?? new Set()).add(e.key));
  }
  const names = new Map<string, string>();
  for (const e of exports) {
    const label = labelOf(e.key, e.name);
    const shared = (keys.get(label)?.size ?? 0) > 1;
    if (!names.has(e.key)) names.set(e.key, shared ? `${e.entry} ${label}` : label);
  }
  return (s) => {
    // A global another package adds to, such as `ReadableStream`, is still TypeScript's.
    if (s.declarations.some((d) => packageOf(d.path) === 'lib')) return `«lib:${s.name}»`;
    const key = keyOf(s) ?? '?#';
    // A module's own name is its path.
    const name = s.name.startsWith('"') ? '*' : withoutBundlerSuffixes(s.name);
    return `«${names.get(key) ?? labelOf(key, name)}»`;
  };
}

/** A statement that declares something for the whole program, such as `declare module '…'`. */
type Ambient = Placed & { entry: string; dir: string };

/** The `declare global` and `declare module '…'` statements in the packages' modules, chunks included. */
function augmentations(files: readonly EntryFile[], program: Program, checker: Checker): Ambient[] {
  const homes = new Map<string, string>();
  for (const f of files) if (!homes.has(packageDir(f.file))) homes.set(packageDir(f.file), f.entry);
  return program.getSourceFileNames().flatMap((path) => {
    const dir = packageDir(path);
    const entry = homes.get(dir);
    const sf = entry === undefined ? undefined : program.getSourceFile(path);
    if (entry === undefined || !sf || !checker.getSymbolAtLocation(sf)) return [];
    return sf.statements.flatMap((node) =>
      isModuleDeclaration(node) &&
      (isStringLiteral(node.name) || node.name.text === 'global') &&
      !isInternal(node)
        ? [{ entry, dir, node, path }]
        : [],
    );
  });
}

/**
 * Reads what each entry point exports, for the API check. Names are followed to
 * the declarations they mean, so a declaration that moves to another file reads
 * the same, and one that starts to mean a different type of the same name
 * doesn't. `@internal` exports and members are left out. A declaration marked
 * `@internal` is still read when an export's type leads to it, without its
 * `@internal` members: whoever has the export has those too.
 */
export function readSurface(files: readonly EntryFile[], ...place: Place): SurfaceExport[] {
  return withProgram(files, place, (program, checker, target) => {
    const found: Found[] = [];
    const ambient: Ambient[] = [];
    for (const { entry, file } of files) {
      const sf = program.getSourceFile(file);
      if (!sf) throw new Error(`readSurface: ${file} isn't in the program`);
      const dir = packageDir(file);
      const mod = checker.getSymbolAtLocation(sf);
      for (const e of mod ? checker.getExportsOfModule(mod) : []) {
        const sym = target(e);
        const key = keyOf(sym);
        if (key && publicOf(placed(sym)).length > 0)
          found.push({ entry, name: e.name, key, dir, sym });
      }
      for (const node of mod ? [] : sf.statements)
        if (!isInternal(node)) ambient.push({ entry, dir, node, path: file });
    }
    ambient.push(...augmentations(files, program, checker));
    const read = reader(checker, target, externalNames(found));
    return [
      ...found.map((e) => ({ entry: e.entry, name: e.name, decls: read(e.dir, e.sym) })),
      ...ambient.map((a) => ({ entry: a.entry, name: AMBIENT, decls: read(a.dir, a) })),
    ];
  });
}

/** Reads the declarations reached from one, numbered in the order they are met. */
function reader(
  checker: Checker,
  target: (s: Symbol) => Symbol,
  external: (s: Symbol) => string,
): (dir: string, start: Symbol | Placed) => SurfaceDecl[] {
  return (dir, start) => {
    const ids = new Map<string, string>();
    const queue: Symbol[] = [];
    const label = (s: Symbol): string => {
      const key = keyOf(s);
      if (!key?.startsWith(dir)) return external(s);
      const id = ids.get(key) ?? `#${ids.size}`;
      if (!ids.has(key)) queue.push(s);
      ids.set(key, id);
      return id;
    };
    const read = ({ node, path }: Placed): SurfaceDecl => {
      const text = fileText(path);
      const statement = statementOf(node);
      const dropped: Edit[] = [];
      const all: Edit[] = [];
      const visit = (n: Node): undefined => {
        if (n !== statement && n !== node && isInternal(n)) {
          dropped.push([n.pos, n.end, '']);
          all.push([n.pos, n.end, '']);
          return undefined;
        }
        const s = isIdentifier(n) ? declaredBy(n, node, checker, target) : undefined;
        if (s && isIdentifier(n)) {
          // `export { A }` in a namespace names the namespace's member too.
          const as = isExportSpecifier(n.parent) && n.parent.name === n ? ` as ${n.text}` : '';
          all.push([n.end - n.text.length, n.end, `${label(s)}${as}`]);
        }
        n.forEachChild(visit);
        return undefined;
      };
      visit(statement);
      return {
        text: edited(statement, text, all),
        shown: withoutBundlerSuffixes(edited(statement, text, dropped)),
      };
    };
    const out: SurfaceDecl[] = [];
    if ('node' in start) out.push(read(start));
    else {
      const id = label(start);
      // Another package's declaration, passed on: which one it is, is all there is to compare.
      if (queue.length === 0) out.push({ text: id, shown: id });
    }
    for (let s = queue.shift(); s; s = queue.shift()) out.push(...reached(s).map(read));
    return out;
  };
}

/** The declaration an identifier in `node` means, unless it names a member, a type parameter, a parameter or a module. */
function declaredBy(
  n: Node,
  node: Node,
  checker: Checker,
  target: (s: Symbol) => Symbol,
): Symbol | undefined {
  const parent = n.parent;
  const names = parent !== node && 'name' in parent && parent.name === n;
  if (names && !(isExportSpecifier(parent) && parent.propertyName === undefined)) return undefined;
  const found = checker.getSymbolAtLocation(n);
  const s = found && target(found);
  if (!s || !(s.flags & DECLARED)) return undefined;
  const first = s.declarations[0]?.resolve();
  return first && (isParameterDeclaration(first) || isSourceFile(first)) ? undefined : s;
}
