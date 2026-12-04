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

    /**
     * The object literals an expression can evaluate to: written inline,
     * bound to a local name, or chosen by a conditional or logical operator.
     */
    const objectsOf = (node, seen = new Set()) => {
      if (!node || seen.has(node)) return [];
      seen.add(node);
      switch (node.type) {
        case "ObjectExpression":
          return [node];
        case "TSAsExpression":
        case "TSSatisfiesExpression":
        case "TSNonNullExpression":
          return objectsOf(node.expression, seen);
        case "ConditionalExpression":
          return [
            ...objectsOf(node.consequent, seen),
            ...objectsOf(node.alternate, seen),
          ];
        case "LogicalExpression":
          // `a && b` yields b when it yields an object; `||` and `??` yield either.
          return node.operator === "&&"
            ? objectsOf(node.right, seen)
            : [...objectsOf(node.left, seen), ...objectsOf(node.right, seen)];
        case "Identifier": {
          let scope = source.getScope(node);
          while (scope) {
            const variable = scope.set.get(node.name);
            if (variable)
              return variable.defs.flatMap((definition) =>
                definition.node.type === "VariableDeclarator"
                  ? bound(definition.node, definition.name, seen)
                  : [],
              );
            scope = scope.upper;
          }
          return [];
        }
        default:
          return [];
      }
    };

    /**
     * The objects a declarator gives a name: its whole initialiser, or for
     * `const { a, ...rest } = init`, the initialiser's objects unless the
     * pattern takes `style` out before the rest.
     */
    const bound = (declarator, name, seen) => {
      if (declarator.id === name) return objectsOf(declarator.init, seen);
      const pattern = declarator.id;
      if (pattern.type !== "ObjectPattern") return [];
      const rest = pattern.properties.find(
        (property) =>
          property.type === "RestElement" && property.argument === name,
      );
      if (!rest) return [];
      const takesStyle = pattern.properties.some(
        (property) => keyName(property) === "style",
      );
      return takesStyle ? [] : objectsOf(declarator.init, seen);
    };

    /** Reports a style property in each object, including nested spreads. */
    const checkObjects = (objects, seen = new Set()) => {
      for (const object of objects) {
        if (seen.has(object)) continue;
        seen.add(object);
        for (const property of object.properties) {
          if (property.type === "SpreadElement")
            checkObjects(objectsOf(property.argument), seen);
          else if (keyName(property) === "style") report(property);
        }
      }
    };

    return {
      JSXAttribute(node) {
        if (node.name.type === "JSXIdentifier" && node.name.name === "style")
          report(node);
      },
      JSXSpreadAttribute(node) {
        checkObjects(objectsOf(node.argument));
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
          checkObjects(objectsOf(node.arguments[1]));
      },
    };
  },
};
