import js from "@eslint/js";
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
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@base-ui/*",
                "@radix-ui/*",
                "radix-ui",
                "@bent/ui/button",
                "@bent/ui/field",
              ],
              message:
                "Fitness builds its controls from UI SDK. Use the @bent/ui/sdk/* entries.",
            },
          ],
        },
      ],
    },
  },
);
