import js from "@eslint/js";
import globals from "globals";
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

/* Screens moved to classes so far. The rest follow as they are reworked. */
const styledFiles = [
  "src/App.tsx",
  "src/ui/**/*.{ts,tsx}",
  "src/navigation/**/*.{ts,tsx}",
  "src/screens/week/**/*.{ts,tsx}",
  "src/screens/shared/**/*.{ts,tsx}",
];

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
  { files: styledFiles, rules: styling },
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
