import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import js from "@eslint/js";
import tailwind from "eslint-plugin-better-tailwindcss";
import hooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
// Each ESLint process writes its own file and renames it into place, so a
// process reading the stylesheet never sees one another is still writing.
const lintThemeDraft = `${lintTheme}.${process.pid}`;
writeFileSync(
  lintThemeDraft,
  `${globalCss}\n@theme {\n${tokens.map((name) => `  --color-${name}: currentColor;`).join("\n")}\n}\n`,
);
renameSync(lintThemeDraft, lintTheme);

/*
 * Colours come from theme tokens. The rule below catches the other ways to
 * write one: Tailwind's palette (`text-white`, `bg-red-500`) and any
 * bracketed value holding a colour literal as one of its parts, such as
 * `bg-[#fff]/50`, `bg-[RGB(0_0_0)]`, `shadow-[0_0_4px_red]`,
 * `bg-[linear-gradient(red,blue)]` or `[border:1px_solid_red]`, with or
 * without variants and `!`. Colour names and functions match in any case.
 * Only utilities and properties that take a colour count, and addresses in
 * `url()` and custom property names don't, so `[font-family:Red_Hat]`,
 * `[color:var(--color-primary)]`, `[border-width:var(--rail_red,3px)]` and
 * `bg-[left]` stay allowed.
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
const colourUtility =
  "(?:bg(?:-(?:linear|radial|conic))?|text|border(?:-(?:[trblxyse]|bs|be))?|ring|ring-offset|outline|fill|stroke|accent|shadow|inset-shadow|inset-ring|drop-shadow|text-shadow|decoration|from|via|to|divide|placeholder|caret)";
const tailwindPalette =
  "(?:black|white|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|taupe|mauve|mist|olive)(?:-\\d{2,3})?";
/** A colour literal: hex, a colour function, a CSS colour name or the `color:` type hint. */
const colourLiteral = [
  "#[0-9a-fA-F]{3,8}(?=[_,)\\]/])",
  `(?:${colourFunctions})\\(`,
  `(?:${namedColours})(?=[_,)\\]/])`,
].join("|");
/** A colour literal as one part of a value: after a separator, outside `url()` and custom property names. */
const colourPart = `(?<=[\\[_,(:])(?<!--[\\w-]*)(?<!${anyCase("url")}\\([^)]*)(?:${colourLiteral})`;
/** Properties that can take a colour, for arbitrary properties such as `[border:1px_solid_red]`. */
const colourProperties = `(?:[\\w-]*${anyCase("color")}|${["background", "border", "outline", "box-shadow", "text-shadow", "fill", "stroke", "text-decoration", "column-rule"].map(anyCase).join("|")}(?:-[\\w-]+)?|--[\\w-]+)`;
const restrictedColour = [
  "^(?:[^:]+:)*!?(?:",
  // Tailwind's palette, such as `text-white` or `bg-red-500/50`.
  `${colourUtility}-${tailwindPalette}(?:/\\S+)?`,
  // A colour utility's bracketed value, such as `bg-[color:var(--x)]` or `shadow-[0_0_4px_red]`.
  `|${colourUtility}-\\[(?:${anyCase("color")}:|[^\\]]*?${colourPart})[^\\]]*\\](?:/\\S+)?`,
  // An arbitrary colour property, such as `[background-color:red]`.
  `|\\[${colourProperties}:[^\\]]*?${colourPart}[^\\]]*\\]`,
  ")!?$",
].join("");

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
