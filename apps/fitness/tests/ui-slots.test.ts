import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const dir = join(import.meta.dir, "../src/components/ui");

/** UI SDK parts name themselves with their own data-slot. */
const sdkModule = /^(?:@ui-sdk\/react|@bent\/ui\/sdk)(?:\/|$)/;

/**
 * Exported components in src/components/ui and whether each sets data-slot,
 * either directly or by rendering a UI SDK part at its root.
 */
function components() {
  const found: { file: string; name: string; slotted: boolean }[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".tsx"))) {
    const source = ts.createSourceFile(
      file,
      readFileSync(join(dir, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const sdkParts = new Set<string>();
    for (const statement of source.statements)
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        sdkModule.test(statement.moduleSpecifier.text)
      ) {
        const bindings = statement.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings))
          for (const element of bindings.elements)
            sdkParts.add(element.name.text);
      }
    const rootTag = (body: ts.Node) => {
      let expression: ts.Node | undefined = body;
      if (ts.isArrowFunction(body) || ts.isFunctionExpression(body))
        expression = body.body;
      if (expression && ts.isBlock(expression))
        expression = expression.statements.find(
          ts.isReturnStatement,
        )?.expression;
      while (expression && ts.isParenthesizedExpression(expression))
        expression = expression.expression;
      if (expression && ts.isJsxElement(expression))
        return expression.openingElement.tagName.getText();
      if (expression && ts.isJsxSelfClosingElement(expression))
        return expression.tagName.getText();
    };
    const exported = (node: ts.Node) =>
      ts.canHaveModifiers(node) &&
      !!ts
        .getModifiers(node)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    const check = (name: string, body: ts.Node | undefined) => {
      if (!body || !/^[A-Z]/.test(name)) return;
      let jsx = false;
      let slotted = false;
      const visit = (node: ts.Node) => {
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))
          jsx = true;
        if (ts.isJsxAttribute(node) && node.name.getText() === "data-slot")
          slotted = true;
        ts.forEachChild(node, visit);
      };
      visit(body);
      const tag = rootTag(body)?.split(".")[0];
      if (tag && sdkParts.has(tag)) slotted = true;
      if (jsx) found.push({ file, name, slotted });
    };
    for (const statement of source.statements) {
      if (!exported(statement)) continue;
      if (ts.isFunctionDeclaration(statement) && statement.name)
        check(statement.name.text, statement.body);
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name))
            check(declaration.name.text, declaration.initializer);
    }
  }
  return found;
}

test("every component in src/components/ui sets a data-slot", () => {
  const all = components();
  expect(all.length).toBeGreaterThan(10);
  expect(
    all
      .filter((component) => !component.slotted)
      .map(({ file, name }) => `${file}: ${name}`),
  ).toEqual([]);
});
