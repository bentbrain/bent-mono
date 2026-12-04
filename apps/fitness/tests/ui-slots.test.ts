import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const dir = join(import.meta.dir, "../src/components/ui");

/** UI SDK parts name themselves with their own data-slot. */
const sdkModule = /^(?:@ui-sdk\/react|@bent\/ui\/sdk)(?:\/|$)/;

/** Every .tsx file under src/components/ui, including nested folders. */
function files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(folder, entry.name))
      : entry.name.endsWith(".tsx")
        ? [join(folder, entry.name)]
        : [],
  );
}

/** The JSX a function can return, through conditionals and fallbacks. */
function roots(fn: ts.Node): ts.Node[] {
  const values: ts.Node[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (!node) return;
    if (ts.isParenthesizedExpression(node)) return add(node.expression);
    if (ts.isConditionalExpression(node)) {
      add(node.whenTrue);
      add(node.whenFalse);
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(node.operatorToken.kind)
    )
      return add(node.right);
    if (
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    )
      values.push(node);
  };
  const body =
    ts.isArrowFunction(fn) ||
    ts.isFunctionExpression(fn) ||
    ts.isFunctionDeclaration(fn)
      ? fn.body
      : fn;
  if (!body) return values;
  if (!ts.isBlock(body)) add(body);
  else
    body.forEachChild(function visit(node) {
      // Returns inside nested functions belong to those functions.
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node)) add(node.expression);
      else node.forEachChild(visit);
    });
  return values;
}

/**
 * Each exported component in src/components/ui, and whether every element
 * it can return at its root sets data-slot or is a UI SDK part.
 */
function components() {
  const found: { file: string; name: string; slotted: boolean }[] = [];
  for (const path of files(dir)) {
    const file = relative(dir, path);
    const source = ts.createSourceFile(
      file,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const sdkParts = new Set<string>();
    for (const statement of source.statements) {
      const bindings =
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        sdkModule.test(statement.moduleSpecifier.text)
          ? statement.importClause?.namedBindings
          : undefined;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          sdkParts.add(element.name.text);
    }
    const slotted = (root: ts.Node) => {
      const opening = ts.isJsxElement(root)
        ? root.openingElement
        : ts.isJsxSelfClosingElement(root)
          ? root
          : undefined;
      if (!opening) return false;
      if (sdkParts.has(opening.tagName.getText().split(".")[0] ?? ""))
        return true;
      return opening.attributes.properties.some(
        (attribute) =>
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText() === "data-slot",
      );
    };
    const check = (name: string, fn: ts.Node | undefined) => {
      if (!fn || !/^[A-Z]/.test(name)) return;
      const returned = roots(fn);
      if (returned.length)
        found.push({ file, name, slotted: returned.every(slotted) });
    };
    const exported = (node: ts.Node) =>
      ts.canHaveModifiers(node) &&
      !!ts
        .getModifiers(node)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    for (const statement of source.statements) {
      if (!exported(statement)) continue;
      if (ts.isFunctionDeclaration(statement) && statement.name)
        check(statement.name.text, statement);
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name))
            check(declaration.name.text, declaration.initializer);
    }
  }
  return found;
}

test("every component in src/components/ui sets a data-slot on its root", () => {
  const all = components();
  expect(all.length).toBeGreaterThan(10);
  expect(
    all
      .filter((component) => !component.slotted)
      .map(({ file, name }) => `${file}: ${name}`),
  ).toEqual([]);
});
