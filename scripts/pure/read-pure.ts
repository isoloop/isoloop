// Reads the files a tsconfig lists, for pure.ts. TypeScript's API stays in this
// file, as scripts/docs/read-api.ts keeps it for the published `.d.ts`.
// pure.test.ts covers it.
import { existsSync, statSync } from 'node:fs';
import {
  isCallExpression,
  isExportDeclaration,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
  isLiteralLikeNode,
  isTemplateLiteralToken,
  SyntaxKind,
  type ExportDeclaration,
  type ImportDeclaration,
  type NamedExports,
  type NamedImports,
  type Node,
  type SourceFile,
} from 'typescript/ast';
import { API, SymbolFlags } from 'typescript/sync';

/** A value one of the files takes from another: `name`, or the whole module without one. */
export type TakenValue = { file: string; line: number; name?: string; from: string };

/**
 * What the files a tsconfig lists do: their errors under `compilerOptions`, not
 * under options of the config, which may have none, and the file
 * that declares each value they import or pass on.
 * Errors in other files they lead to are left out, but for a `/// <reference>`
 * line: what it brings in, every file of the program sees. Types aren't values.
 */
export function readPure(
  config: string,
  compilerOptions: object,
  cwd: string,
  /** What the file system does, unless given (pure.test.ts). */
  useCaseSensitiveFileNames?: boolean,
): {
  files: readonly string[];
  errors: { file: string; line: number; text: string }[];
  values: TakenValue[];
} {
  const api = new API({ cwd, useCaseSensitiveFileNames });
  try {
    const fault = (text: string, line = 1) => ({
      files: [],
      errors: [{ file: config, line, text }],
      values: [],
    });
    if (!existsSync(config)) return fault("doesn't exist");
    const read = api.readConfigFile(config);
    if (read.error) return fault(read.error.text, (read.error.startPosition?.line ?? 0) + 1);
    const list = typeof read.config === 'object' ? read.config : null;
    const others = Object.keys(list ?? {}).filter((key) => key !== 'files');
    if (others.length > 0)
      return fault(`has \`${others.join('`, `')}\`, but may only have \`files\``);
    const parsed = api.parseJsonConfigFileContent(
      { files: list && 'files' in list ? (list.files ?? []) : [], compilerOptions },
      { configFileName: config },
    );
    const { fileNames: files, options } = parsed;
    const [wrong] = parsed.errors;
    if (wrong) return fault(wrong.text);
    const gone = files.find((f) => !existsSync(f));
    if (gone !== undefined) return fault(`lists ${gone}, which doesn't exist`);
    const other = files.find((f) => !/\.[cm]?tsx?$/.test(f) || !statSync(f).isFile());
    if (other !== undefined) return fault(`lists ${other}, which isn't a TypeScript file`);
    const program = api.createProgram(files, options);
    const checker = program.getProject().checker;
    const diagnostics = [
      ...program.getSyntacticDiagnostics(files),
      ...program.getSemanticDiagnostics(files),
    ].map((d) => ({
      file: d.fileName ?? config,
      line: (d.startPosition?.line ?? 0) + 1,
      text: d.text,
    }));
    const hiding = program.getSourceFileNames().flatMap((file) => {
      const sf = program.getSourceFile(file);
      if (!sf || program.isSourceFileDefaultLibrary(sf)) return [];
      return hides(sf, files.includes(file)).map(({ pos, text }) => ({
        file,
        line: sf.getLineAndCharacterOfPosition(pos).line + 1,
        text,
      }));
    });
    // The types a line of ours brings in can have dozens more: name ours alone.
    const ours = hiding.filter((h) => !h.file.includes('/node_modules/'));
    const errors = [...diagnostics, ...(ours.length > 0 ? ours : hiding)];
    const values = files.flatMap((file) => {
      const sf = program.getSourceFile(file);
      if (!sf) throw new Error(`readPure: ${file} isn't in the program`);
      return takenBy(sf).flatMap(({ node, name }): TakenValue[] => {
        const found = checker.getSymbolAtLocation(node);
        const sym =
          found && found.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
        // Not the declaration's `path`: that's in lower case where file names ignore case.
        const [decl] = sym?.declarations ?? [];
        const from = decl?.resolve()?.getSourceFile().fileName ?? decl?.path;
        // One that leads nowhere is an error already.
        if (from === undefined) return [];
        const line = sf.getLineAndCharacterOfPosition(node.end).line + 1;
        return [{ file, line, from, ...(name === undefined ? {} : { name }) }];
      });
    });
    return { files, errors, values };
  } finally {
    api.close();
  }
}

/** What the comments of each file say, without `//`, `/*` and the stars, and on one line. */
export function readComments(files: string[], cwd: string): Map<string, string> {
  const api = new API({ cwd });
  try {
    // Only parsed: nothing they import is read.
    const program = api.createProgram(files, { allowJs: true, noResolve: true, noLib: true });
    return new Map(
      files.map((file) => {
        const sf = program.getSourceFile(file);
        if (!sf) throw new Error(`readComments: ${file} isn't in the program`);
        const said = commentsIn(sf).map((c) => c.text.replaceAll(/^[\s/*]+/gm, ' '));
        return [file, said.join(' ').replaceAll(/\s+/g, ' ')];
      }),
    );
  } finally {
    api.close();
  }
}

/**
 * The comments of a file, of every style and wherever they stand. TypeScript
 * finds the strings, templates, regular expressions and JSX text; in what's
 * left, `//` and `/*` can only start a comment.
 */
function commentsIn(sf: SourceFile): { pos: number; text: string }[] {
  let code = sf.text;
  const visit = (n: Node): undefined => {
    if (isLiteralLikeNode(n) || isTemplateLiteralToken(n)) {
      const start = n.getStart(sf);
      code = code.slice(0, start) + '_'.repeat(n.end - start) + code.slice(n.end);
    }
    n.forEachChild(visit);
    return undefined;
  };
  visit(sf);
  return [...code.matchAll(/\/\/.*|\/\*[^]*?\*\//g)].map((m) => ({ pos: m.index, text: m[0] }));
}

/** The lines of a file that would keep a browser name from being an error. */
function hides(sf: SourceFile, listed: boolean): { pos: number; text: string }[] {
  const references = [
    ...sf.libReferenceDirectives,
    ...sf.typeReferenceDirectives,
    ...sf.referencedFiles,
  ].map((r) => ({
    pos: r.pos,
    text: `\`/// <reference>\` to ${r.fileName} brings its names into every listed file`,
  }));
  if (!listed) return references;
  // As TypeScript finds them: first in a comment or on a line of one, in any case.
  const comments = commentsIn(sf).flatMap(({ pos, text }) =>
    [...text.matchAll(/(?:^|\/\/|\/\*)[\s/*]*(@ts-(?:ignore|expect-error|nocheck))/gim)].map(
      (m) => ({
        pos: pos + m.index + m[0].length,
        text: `\`${m[1]}\` hides what this check looks for`,
      }),
    ),
  );
  const declared = sf.statements.flatMap((s) => {
    const word = s.getModifiers()?.find((m) => m.kind === SyntaxKind.DeclareKeyword);
    // The usual way to brand a type, which gives no value anything.
    const brand = /\bdeclare const [^\s:]+: unique symbol;?$/.test(sf.text.slice(s.pos, s.end));
    return word && !brand
      ? [{ pos: word.end, text: "`declare` names something this file doesn't have" }]
      : [];
  });
  return [...references, ...comments, ...declared];
}

type Taken = { node: Node; name?: string };

/** Where a file names a value of another module, or loads one whole (no `name`). */
function takenBy(sf: Node): Taken[] {
  const out: Taken[] = [];
  const visit = (n: Node): undefined => {
    if (isImportDeclaration(n) || isExportDeclaration(n)) {
      const values = isImportDeclaration(n) ? importedBy(n) : passedOnBy(n);
      // `import { type A }` names no value but still loads the module.
      if (values?.length === 0 && n.moduleSpecifier) out.push({ node: n.moduleSpecifier });
      else if (values && n.moduleSpecifier) out.push(...values);
    } else if (isCallExpression(n) && n.expression.kind === SyntaxKind.ImportKeyword) {
      const [module] = n.arguments;
      if (module) out.push({ node: module });
    }
    n.forEachChild(visit);
    return undefined;
  };
  visit(sf);
  return out;
}

/** The values an import names, or `undefined` for `import type`. */
function importedBy({ importClause, moduleSpecifier }: ImportDeclaration): Taken[] | undefined {
  if (importClause?.phaseModifier === SyntaxKind.TypeKeyword) return undefined;
  const { name, namedBindings: names } = importClause ?? {};
  const out: Taken[] = name ? [{ node: name, name: name.text }] : [];
  if (names) out.push(...(isNamedImports(names) ? valuesIn(names) : [{ node: moduleSpecifier }]));
  return out;
}

/** The values an export names, or `undefined` for `export type`. */
function passedOnBy({ isTypeOnly, exportClause: names }: ExportDeclaration): Taken[] | undefined {
  if (isTypeOnly) return undefined;
  return names && isNamedExports(names) ? valuesIn(names) : [];
}

function valuesIn({ elements }: NamedImports | NamedExports): Taken[] {
  return [...elements].flatMap(({ isTypeOnly, propertyName, name }) =>
    isTypeOnly ? [] : [{ node: name, name: (propertyName ?? name).text }],
  );
}
