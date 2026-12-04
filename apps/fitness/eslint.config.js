import js from "@eslint/js";
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import tailwind from "eslint-plugin-better-tailwindcss";
import ts from "typescript-eslint";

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
const stylesheet =
  "\\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)(?:[?#].*)?$";
const stylesheetMessage =
  "Style with Tailwind classes. src/styles.css is the only stylesheet, and only the root route imports it.";

/** Props objects passed to createElement, cloneElement or the JSX runtime. */
const propsCall =
  "CallExpression:matches([callee.name=/^(createElement|cloneElement|jsxs?|jsxDEV)$/], [callee.property.name=/^(createElement|cloneElement)$/])";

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
          selector: `JSXAttribute[name.name='style'], JSXSpreadAttribute Property[key.name='style'], JSXSpreadAttribute Property[key.value='style'], ${propsCall} > ObjectExpression Property[key.name='style'], ${propsCall} > ObjectExpression Property[key.value='style']`,
          message:
            "Style with Tailwind classes. A value only known at runtime may use `style` behind an eslint-disable comment that says why.",
        },
        {
          selector: `ImportExpression[source.value=/${stylesheet}/]`,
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
    plugins: { "better-tailwindcss": tailwind },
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
              pattern:
                "\\[(?:color:|--[\\w-]+:)?(?:#|rgba?\\(|hsla?\\(|oklch\\(|oklab\\(|lab\\(|lch\\(|color-mix\\(|color\\()",
              message:
                "Use a colour token from the theme in src/styles.css instead of an arbitrary colour.",
            },
            {
              // Named colours such as bg-[red] or [color:navy].
              pattern:
                "(?:^|:)!?(?:bg|text|border(?:-[trblxyse])?|outline|ring(?:-offset)?|fill|stroke|shadow|inset-shadow|drop-shadow|decoration|accent|caret|from|via|to|divide|placeholder)-\\[(?:color:)?[a-zA-Z]+\\]|\\[(?:background-|border-|outline-|text-decoration-)?color:[a-zA-Z]+\\]",
              message:
                "Use a colour token from the theme in src/styles.css instead of an arbitrary colour.",
            },
          ],
        },
      ],
    },
  },
);
