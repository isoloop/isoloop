// Reads the files a tsconfig lists, for pure.ts. TypeScript's API stays in this
// file, as scripts/docs/read-api.ts keeps it for the published `.d.ts`.
// pure.test.ts covers it.
import {
  isCallExpression,
  isExportDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
  isStringLiteral,
  SyntaxKind,
  type Node,
} from 'typescript/ast';
import { API, SymbolFlags } from 'typescript/sync';

/** A value one of the files takes from another: `name`, or the whole module without one. */
export type TakenValue = { file: string; line: number; name?: string; from: string };

/**
 * What a tsconfig's own files do: their errors under that config, and the file
 * that declares each value they import or pass on.
 * Errors in other files they lead to are left out. Types aren't values.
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
    const program = api.createProgram(files, options);
    const checker = program.getProject().checker;
    const errors = [
      ...wrong,
      ...program.getSyntacticDiagnostics(files),
      ...program.getSemanticDiagnostics(files),
    ].map((d) => ({
      file: d.fileName ?? config,
      line: (d.startPosition?.line ?? 0) + 1,
      text: d.text,
    }));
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

/** Where a file names a value of another module, or loads one whole (no `name`). */
function takenBy(sf: Node): { node: Node; name?: string }[] {
  const out: { node: Node; name?: string }[] = [];
  const visit = (n: Node): undefined => {
    if (isImportDeclaration(n)) {
      const clause = n.importClause;
      if (clause?.phaseModifier === SyntaxKind.TypeKeyword) return undefined;
      const names = clause?.namedBindings;
      if (clause?.name) out.push({ node: clause.name, name: clause.name.text });
      if (names && isNamedImports(names)) takeNames(names.elements);
      else if (names || !clause) out.push({ node: n.moduleSpecifier });
    } else if (isExportDeclaration(n) && n.moduleSpecifier && !n.isTypeOnly) {
      if (n.exportClause && isNamedExports(n.exportClause)) takeNames(n.exportClause.elements);
      else out.push({ node: n.moduleSpecifier });
    } else if (isCallExpression(n) && n.expression.kind === SyntaxKind.ImportKeyword) {
      const [module] = n.arguments;
      if (module) out.push({ node: module });
    }
    n.forEachChild(visit);
    return undefined;
  };
  const takeNames = (
    names: Iterable<{ isTypeOnly: boolean; propertyName?: Node; name: Node }>,
  ): void => {
    for (const { isTypeOnly, propertyName, name } of names) {
      const own = propertyName ?? name;
      if (!isTypeOnly && (isIdentifier(own) || isStringLiteral(own)))
        out.push({ node: name, name: own.text });
    }
  };
  visit(sf);
  return out;
}
