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

/**
 * What a function can return at its root, through conditionals, fallbacks and
 * local bindings. A name it can't resolve stays in the list, so the check
 * treats it as unslotted.
 */
function roots(fn: ts.Node): ts.Node[] {
  const values: ts.Node[] = [];
  const seen = new Set<ts.Node>();
  /** The const a name refers to where it is used, from its nearest block. */
  const resolve = (name: ts.Identifier) => {
    for (let node: ts.Node = name; node !== fn; node = node.parent) {
      if (!ts.isBlock(node)) continue;
      for (const statement of node.statements)
        if (
          ts.isVariableStatement(statement) &&
          statement.declarationList.flags & ts.NodeFlags.Const
        )
          for (const declaration of statement.declarationList.declarations)
            if (
              ts.isIdentifier(declaration.name) &&
              declaration.name.text === name.text
            )
              return declaration;
    }
  };
  const add = (node: ts.Node | undefined): void => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return add(node.expression);
    if (ts.isIdentifier(node)) {
      const declaration = resolve(node);
      if (declaration) return add(declaration.initializer);
      values.push(node);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      add(node.whenTrue);
      add(node.whenFalse);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      // `a && <b />` renders <b /> or nothing; `a || b` and `a ?? b` render either.
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken)
        return add(node.right);
      if (
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      ) {
        add(node.left);
        add(node.right);
        return;
      }
    }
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
  return files(dir).flatMap((path) =>
    analyse(relative(dir, path), readFileSync(path, "utf8")),
  );
}

/** The exported components in one source file, and whether each is slotted. */
function analyse(file: string, text: string) {
  const found: { file: string; name: string; slotted: boolean }[] = [];
  {
    const source = ts.createSourceFile(
      file,
      text,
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

test("the slot check reads every root a component can render", () => {
  const verdicts = analyse(
    "probe.tsx",
    `import { DialogContent } from "@ui-sdk/react/dialog";
export function Descendant() { return <div><span data-slot="label" /></div>; }
export const Fragment = () => <><span data-slot="x" /></>;
export const Fallback = ({ a }: { a?: unknown }) => (a as never) ?? <div data-slot="fallback" />;
export const LeftRoot = () => (<div />) ?? <div data-slot="fallback" />;
export const EitherRoot = ({ a }: { a: boolean }) => (a ? <div data-slot="a" /> : <span />);
export function Nested() { const inner = () => <div />; return <div data-slot="nested">{inner()}</div>; }
export const Sdk = () => <DialogContent />;
export const Slotted = () => <div data-slot="ok" />;
export function Bound() { const root = <div />; return root; }
export function BoundEither({ a }: { a: boolean }) { const root = <div />; return a ? root : <div data-slot="b" />; }
export function BoundSlotted() { const root = <div data-slot="bound" />; return root; }
export function Shadowed({ a }: { a: boolean }) { const root = <div />; if (a) { const root = <div data-slot="active" />; return root; } return root; }
export function ShadowedSlotted({ a }: { a: boolean }) { const root = <div data-slot="outer" />; if (a) { const root = <div data-slot="inner" />; return root; } return root; }
export const Passthrough = ({ children }: { children: unknown }) => children as never;`,
  );
  expect(Object.fromEntries(verdicts.map((v) => [v.name, v.slotted]))).toEqual({
    Descendant: false,
    Fragment: false,
    Fallback: false,
    LeftRoot: false,
    EitherRoot: false,
    Nested: true,
    Sdk: true,
    Slotted: true,
    Bound: false,
    BoundEither: false,
    BoundSlotted: true,
    Shadowed: false,
    ShadowedSlotted: true,
    Passthrough: false,
  });
});

test("every component in src/components/ui sets a data-slot on its root", () => {
  const all = components();
  expect(all.length).toBeGreaterThan(10);
  expect(
    all
      .filter((component) => !component.slotted)
      .map(({ file, name }) => `${file}: ${name}`),
  ).toEqual([]);
});
