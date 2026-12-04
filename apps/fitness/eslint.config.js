import js from "@eslint/js";
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import tailwind from "eslint-plugin-better-tailwindcss";
import ts from "typescript-eslint";
import noInlineStyle from "./eslint-rules/no-inline-style.js";
import stylesheetExtensions from "./eslint-rules/stylesheet-extensions.json" with { type: "json" };

/** Elements the UI SDK agent bridge can't see, with the part to use instead. */
const rawControls = {
  button: "Button from @bent/ui/sdk/button",
  input: "a field from @bent/ui/sdk/field or ./fields",
  select: "Select or Segments from @bent/ui/sdk/field",
  textarea: "Textarea from @bent/ui/sdk/field",
  details: "Disclosure from @bent/ui/sdk/disclosure",
  summary: "Disclosure from @bent/ui/sdk/disclosure",
  dialog: "Dialog from @ui-sdk/react/dialog, or ConfirmButton",
  progress: "Meter from @bent/ui/sdk/meter",
  meter: "Meter from @bent/ui/sdk/meter",
};

/** Imports of UI kits other than UI SDK. */
const otherKits = {
  group: [
    "@base-ui/*",
    "@radix-ui/*",
    "radix-ui",
    "@bent/ui/button",
    "@bent/ui/field",
  ],
  message:
    "Fitness builds its controls from UI SDK. Use the @bent/ui/sdk/* entries.",
};

/** A stylesheet path, with any query or fragment. */
const stylesheet = `\\.(?:${stylesheetExtensions.join("|")})(?:[?#].*)?$`;
const stylesheetMessage =
  "Style with Tailwind classes. src/styles.css is the only stylesheet, and only the root route imports it.";

/** CSS named colours, which only theme tokens may stand in for. */
const namedColours =
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(
    " ",
  );

/** A regular expression source that matches a word in any letter case. */
const anyCase = (word) =>
  word.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);

/**
 * A class whose own arbitrary value or property holds a literal colour, as
 * Tailwind reads it: any letter case, with underscores for spaces. Quoted
 * content, url() arguments and arbitrary variant selectors are left alone.
 */
const literalColour = (() => {
  const before = "(?<![a-zA-Z0-9-])";
  const after = "(?![a-zA-Z0-9-])";
  const functions = [
    "rgba?",
    "hsla?",
    "hwb",
    "oklch",
    "oklab",
    "lab",
    "lch",
    "color-mix",
    "color",
  ].map(anyCase);
  const colour = `(?:${before}(?:${namedColours.map(anyCase).join("|")})${after}|#[0-9a-fA-F]{3,8}${after}|${before}(?:${functions.join("|")})\\()`;
  // A url() argument or a quoted string is passed over whole: it names an
  // asset or content, not a colour.
  const url = `${anyCase("url")}\\(`;
  const part = `(?:${url}[^)]*\\)|'[^']*'|"[^"]*"|(?!${url})[^\\]'"])`;
  return `(?:^|:)!?(?:[a-z][a-z0-9-]*-)?\\[(?![&@])${part}*?${colour}${part}*\\](?:\\/[^\\s:]+)?!?$`;
})();

export default ts.config(
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    // Browser agents only see UI SDK components, so the app builds every
    // control from them.
    files: ["src/**/*.ts", "src/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...Object.entries(rawControls).flatMap(([element, instead]) => [
          {
            selector: `JSXOpeningElement[name.name="${element}"]`,
            message: `Browser agents can't see a raw <${element}>. Use ${instead}.`,
          },
          {
            selector: `CallExpression[callee.property.name="createElement"][arguments.0.value="${element}"], CallExpression[callee.name="createElement"][arguments.0.value="${element}"]`,
            message: `Browser agents can't see a raw <${element}>. Use ${instead}.`,
          },
        ]),
        {
          selector:
            "ImportExpression[source.value=/^(@base-ui\\/|@radix-ui\\/|radix-ui$|@bent\\/ui\\/(button|field)$)/]",
          message:
            "Fitness builds its controls from UI SDK. Use the @bent/ui/sdk/* entries.",
        },
        {
          selector: `ImportExpression[source.value=/${stylesheet}/], ImportExpression > TemplateLiteral[expressions.length=0] > TemplateElement[value.cooked=/${stylesheet}/]`,
          message: stylesheetMessage,
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            otherKits,
            { regex: stylesheet, message: stylesheetMessage },
          ],
        },
      ],
    },
  },
  {
    // The root route loads the Tailwind entry stylesheet as a URL.
    files: ["src/routes/__root.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            otherKits,
            {
              regex: `^(?!\\.\\./styles\\.css\\?url$).*${stylesheet}`,
              message: stylesheetMessage,
            },
          ],
        },
      ],
    },
  },
  { ...comments.recommended, ignores: ["src/routeTree.gen.ts"] },
  {
    ignores: ["src/routeTree.gen.ts"],
    rules: {
      "@eslint-community/eslint-comments/require-description": "error",
      "@eslint-community/eslint-comments/no-unused-disable": "error",
    },
  },
  {
    // Classes come from Tailwind and its theme tokens only.
    files: ["src/**/*.ts", "src/**/*.tsx"],
    plugins: {
      "better-tailwindcss": tailwind,
      fitness: { rules: { "no-inline-style": noInlineStyle } },
    },
    settings: {
      "better-tailwindcss": {
        entryPoint: "src/styles.css",
        selectors: {
          extends: [
            {
              kind: "variable",
              name: "^\\w*(?:[cC]lass|[cC]lasses|ClassName)$",
              match: [{ type: "strings" }],
            },
          ],
        },
      },
    },
    rules: {
      "fitness/no-inline-style": "error",
      "better-tailwindcss/no-unknown-classes": "error",
      "better-tailwindcss/no-conflicting-classes": "error",
      "better-tailwindcss/no-duplicate-classes": "error",
      "better-tailwindcss/no-unnecessary-whitespace": "error",
      "better-tailwindcss/enforce-consistent-class-order": "error",
      "better-tailwindcss/no-restricted-classes": [
        "error",
        {
          restrict: [
            {
              pattern: literalColour,
              message:
                "Use a colour token from the theme in src/styles.css instead of an arbitrary colour.",
            },
          ],
        },
      ],
    },
  },
);
