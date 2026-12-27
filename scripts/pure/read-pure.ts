// Reads the files a tsconfig lists, for pure.ts. TypeScript's API stays in this
// file, as scripts/docs/read-api.ts keeps it for the published `.d.ts`.
// pure.test.ts covers it.
import { existsSync } from 'node:fs';
import {
  isCallExpression,
  isExportDeclaration,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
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
 * What a tsconfig's own files do: their errors under that config, and the file
 * that declares each value they import or pass on.
 * Errors in other files they lead to are left out, but for a `/// <reference>`
 * line: what it brings in, every file of the program sees. Types aren't values.
 */
export function readPure(
  config: string,
  cwd: string,
): {
  files: readonly string[];
  errors: { file: string; line: number; text: string }[];
  values: TakenValue[];
} {
  const api = new API({ cwd });
  try {
    const { fileNames: files, options, errors: wrong } = api.parseConfigFile(config);
    const inConfig = (text: string) => ({ file: config, line: 1, text });
    const missing = files.filter((f) => !existsSync(f));
    if (files.length === 0 || missing.length > 0) {
      const errors = missing.map((f) => inConfig(`lists ${f}, which doesn't exist`));
      if (files.length === 0) errors.push(inConfig('lists no files'));
      return { files, errors, values: [] };
    }
    const program = api.createProgram(files, options);
    const checker = program.getProject().checker;
    const diagnostics = [
      ...wrong,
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
        const from = sym?.declarations[0]?.path;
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
  const comments = [...sf.text.matchAll(/@ts-(?:ignore|expect-error|nocheck)/g)].map((m) => ({
    pos: m.index,
    text: `\`${m[0]}\` hides what this check looks for`,
  }));
  const declared = sf.statements.flatMap((s) => {
    const word = s.getModifiers()?.find((m) => m.kind === SyntaxKind.DeclareKeyword);
    return word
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
