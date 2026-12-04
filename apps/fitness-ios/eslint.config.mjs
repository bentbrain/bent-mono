import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import js from "@eslint/js";
import tailwind from "eslint-plugin-better-tailwindcss";
import hooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-eslint";

/*
 * Styling is Uniwind classes only. A style object is allowed only for a
 * value computed at runtime, such as an animation, a measured size or chart
 * geometry, behind an eslint-disable comment that says why.
 */
const styling = {
  "no-restricted-syntax": [
    "error",
    {
      // `style` and the other style props, such as `contentContainerStyle`.
      selector: "JSXAttribute[name.name=/^(style|[A-Za-z]+Style)$/] > JSXExpressionContainer",
      message:
        "Style with Uniwind classes. Use a style object only for a runtime value, with a described eslint-disable.",
    },
  ],
  "no-restricted-imports": [
    "error",
    {
      paths: [{ name: "react-native", importNames: ["StyleSheet"], message: "Style with Uniwind classes." }],
    },
  ],
};

/*
 * Class checks read the theme from global.css. Colour tokens live per
 * appearance under `@layer theme`, which Uniwind reads and Tailwind's class
 * list does not, so the checks read a copy of global.css that also declares
 * each token in `@theme`. Unknown and conflicting classes then include
 * token utilities such as `bg-card` and `accent-primary/50`.
 */
const globalCss = readFileSync(new URL("global.css", import.meta.url), "utf8");
const tokens = [...new Set([...globalCss.matchAll(/--color-([\w-]+):/g)].map(([, name]) => name))];
const lintTheme = fileURLToPath(new URL("node_modules/.cache/fitness-ios-lint/theme.css", import.meta.url));
mkdirSync(dirname(lintTheme), { recursive: true });
writeFileSync(
  lintTheme,
  `${globalCss}\n@theme {\n${tokens.map((name) => `  --color-${name}: currentColor;`).join("\n")}\n}\n`,
);

/*
 * Colours come from theme tokens. These patterns catch the other ways to
 * write one: Tailwind's palette (`text-white`, `bg-red-500`), arbitrary
 * values (`bg-[#fff]/50`, `bg-[white]`, `bg-[RGB(0_0_0)]`) and arbitrary
 * properties that set a colour (`[background-color:red]`,
 * `[border:1px_solid_red]`), with or without variants and `!`. CSS colour
 * names and functions match in any case. Other arbitrary values, such as
 * `bg-[left]` and `[border-width:3px]`, stay allowed.
 */
/** `word` as a pattern matching it in any case. */
const anyCase = (word) => word.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
const namedColours =
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
    .split(" ")
    .map(anyCase)
    .join("|");
const colourFunctions = [
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "light-dark",
]
  .map(anyCase)
  .join("|");
/** A colour inside an arbitrary value: hex, a colour function or a CSS colour name. */
const colourValue = `(?:#|(?:${colourFunctions})\\(|(?:${namedColours})(?![a-zA-Z0-9-]))`;
const colourUtility =
  "(?:bg|text|border(?:-(?:[trblxyse]|bs|be))?|ring|ring-offset|outline|fill|stroke|accent|shadow|inset-shadow|inset-ring|drop-shadow|text-shadow|decoration|from|via|to|divide|placeholder|caret)";
const tailwindPalette =
  "(?:black|white|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|taupe|mauve|mist|olive)(?:-\\d{2,3})?";
const arbitraryColour = `\\[(?:${anyCase("color")}:|${colourValue})[^\\]]*\\]`;
const colourShorthands = [
  "background",
  "border",
  "outline",
  "box-shadow",
  "text-shadow",
  "fill",
  "stroke",
  "text-decoration",
  "column-rule",
]
  .map(anyCase)
  .join("|");
const colourProperty = [
  // Properties that only set a colour, such as `background-color`.
  `\\[[\\w-]*${anyCase("color")}:[^\\]]*\\]`,
  // Shorthands whose value includes a colour, such as `border:1px_solid_red`.
  `\\[(?:${colourShorthands})(?:-[\\w-]+)?:(?:[^\\]]*[^a-zA-Z0-9\\]-])?${colourValue}[^\\]]*\\]`,
].join("|");
const restrictedColour = `^(?:[^:]+:)*!?(?:${colourUtility}-(?:${tailwindPalette}|${arbitraryColour})(?:/\\S+)?|${colourProperty})!?$`;

const classes = {
  plugins: { "better-tailwindcss": tailwind },
  settings: {
    "better-tailwindcss": {
      entryPoint: lintTheme,
      selectors: {
        extends: [
          { kind: "attribute", name: "^\\w+ClassName$" },
          { kind: "attribute", match: [{ type: "strings" }], name: "^\\w+ClassName$" },
        ],
      },
    },
  },
  rules: {
    "better-tailwindcss/no-unknown-classes": "error",
    "better-tailwindcss/no-conflicting-classes": "error",
    "better-tailwindcss/no-duplicate-classes": "error",
    "better-tailwindcss/enforce-consistent-class-order": "error",
    "better-tailwindcss/no-restricted-classes": [
      "error",
      {
        restrict: [
          {
            pattern: restrictedColour,
            message: "Use a colour token from global.css instead of a Tailwind palette or arbitrary colour.",
          },
        ],
      },
    ],
  },
};

export default ts.config(
  { ignores: ["ios/**", "node_modules/**", ".expo/**", "dist/**"] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  { files: ["src/**/*.{ts,tsx}"], rules: styling },
  { files: ["src/**/*.{ts,tsx}"], ...classes },
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": hooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  comments.recommended,
  {
    rules: {
      "@eslint-community/eslint-comments/require-description": ["error", { ignore: ["eslint-enable"] }],
      "@eslint-community/eslint-comments/no-unused-disable": "error",
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ["*.js", "modules/fitness-health/app.plugin.js", "modules/workout-activity/*.js"],
    languageOptions: { sourceType: "commonjs" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
