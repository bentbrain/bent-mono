// Fitness styles elements with Tailwind classes. This rule finds a `style`
// prop however it reaches an element: as a JSX attribute, inside a spread
// object (written inline or bound to a local name), or in the props passed
// to createElement, cloneElement or the JSX runtime.

const propsCalls = new Set([
  "createElement",
  "cloneElement",
  "jsx",
  "jsxs",
  "jsxDEV",
]);

/** The property name of a non-computed or string-keyed object property. */
function keyName(property) {
  if (property.type !== "Property") return undefined;
  if (property.key.type === "Identifier" && !property.computed)
    return property.key.name;
  if (property.key.type === "Literal") return String(property.key.value);
  if (
    property.key.type === "TemplateLiteral" &&
    property.key.expressions.length === 0
  )
    return property.key.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow inline style props; style with Tailwind classes instead.",
    },
    messages: {
      style:
        "Style with Tailwind classes. A value only known at runtime may use `style` behind an eslint-disable comment that says why.",
    },
    schema: [],
  },
  create(context) {
    const source = context.sourceCode;
    const reported = new Set();
    const report = (node) => {
      if (reported.has(node)) return;
      reported.add(node);
      context.report({ node, messageId: "style" });
    };

    /** The object literal an expression is, or a local const name binds. */
    const objectOf = (node, seen = new Set()) => {
      if (!node) return undefined;
      if (node.type === "ObjectExpression") return node;
      if (
        node.type === "TSAsExpression" ||
        node.type === "TSSatisfiesExpression"
      )
        return objectOf(node.expression, seen);
      if (node.type !== "Identifier" || seen.has(node)) return undefined;
      seen.add(node);
      let scope = source.getScope(node);
      while (scope) {
        const variable = scope.set.get(node.name);
        if (variable) {
          for (const definition of variable.defs)
            if (definition.node.type === "VariableDeclarator")
              return objectOf(definition.node.init, seen);
          return undefined;
        }
        scope = scope.upper;
      }
      return undefined;
    };

    /** Reports a style property in an object, including nested spreads. */
    const checkObject = (object, seen = new Set()) => {
      if (!object || seen.has(object)) return;
      seen.add(object);
      for (const property of object.properties) {
        if (property.type === "SpreadElement")
          checkObject(objectOf(property.argument), seen);
        else if (keyName(property) === "style") report(property);
      }
    };

    return {
      JSXAttribute(node) {
        if (node.name.type === "JSXIdentifier" && node.name.name === "style")
          report(node);
      },
      JSXSpreadAttribute(node) {
        checkObject(objectOf(node.argument));
      },
      CallExpression(node) {
        const callee =
          node.callee.type === "Identifier"
            ? node.callee.name
            : node.callee.type === "MemberExpression" &&
                node.callee.property.type === "Identifier"
              ? node.callee.property.name
              : undefined;
        if (callee && propsCalls.has(callee))
          checkObject(objectOf(node.arguments[1]));
      },
    };
  },
};
