import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import js from "@eslint/js";
import tailwind from "eslint-plugin-better-tailwindcss";
import hooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { readFileSync } from "node:fs";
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
 * Class checks read the theme from global.css. Classes are checked in
 * `className` and the other `…ClassName` props, and in `cn` and `cva` calls.
 * Colours come from theme tokens, never arbitrary values such as `bg-[#fff]`.
 */
/*
 * Colour tokens live per appearance under `@layer theme` in global.css,
 * which Uniwind reads and Tailwind's class list does not. Their utilities,
 * such as `bg-card` and `accent-primary/50`, count as known classes.
 */
const tokens = [
  ...new Set(
    [...readFileSync(new URL("global.css", import.meta.url), "utf8").matchAll(/--color-([\w-]+):/g)].map(
      ([, name]) => name,
    ),
  ),
];
const tokenClasses = `^(?:[\\w-]+:)*(?:bg|text|border(?:-[trblxy])?|accent|ring|outline|fill|stroke|shadow|divide|decoration|caret)-(?:${tokens.join("|")})(?:/\\d+)?$`;

const classes = {
  plugins: { "better-tailwindcss": tailwind },
  settings: {
    "better-tailwindcss": {
      entryPoint: "global.css",
      selectors: {
        extends: [
          { kind: "attribute", name: "^\\w+ClassName$" },
          { kind: "attribute", match: [{ type: "strings" }], name: "^\\w+ClassName$" },
        ],
      },
    },
  },
  rules: {
    "better-tailwindcss/no-unknown-classes": ["error", { ignore: [tokenClasses] }],
    "better-tailwindcss/no-conflicting-classes": "error",
    "better-tailwindcss/no-duplicate-classes": "error",
    "better-tailwindcss/enforce-consistent-class-order": "error",
    "better-tailwindcss/no-restricted-classes": [
      "error",
      {
        restrict: [
          {
            pattern:
              "^(?:.+:)?(?:bg|text|border(?:-[trblxy])?|ring|outline|fill|stroke|accent|shadow|decoration|from|via|to|divide|placeholder|caret)-\\[(?:#|rgb|hsl|oklch|color).*\\]$",
            message: "Use a colour token from global.css instead of an arbitrary colour.",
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
