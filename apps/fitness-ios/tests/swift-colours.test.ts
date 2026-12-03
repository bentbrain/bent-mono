import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/*
 * The widgets, the Live Activity and the Apple Watch app take their colours
 * from FitnessPalette.swift, whose values follow the tokens in global.css.
 */
const root = new URL("..", import.meta.url).pathname;
const swiftRoot = join(root, "modules/workout-activity/ios");
const paletteFile = "Shared/FitnessPalette.swift";
const css = readFileSync(join(root, "global.css"), "utf8");

function swiftFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "Tests" || entry.name === ".build" ? [] : swiftFiles(path);
    return entry.name.endsWith(".swift") ? [path] : [];
  });
}

/** A token's value in the light or dark block of global.css. */
function token(variant: string, name: string) {
  const block = new RegExp(`@variant ${variant} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  return new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6});`).exec(block)?.[1]?.toLowerCase();
}

/** Colour values written in Swift: RGB or white components, literals, hex, or a named hue. */
const literal =
  /Color\(\s*(?:red|white|hue|\.sRGB|displayP3):|UIColor\(\s*(?:red|white|hue|displayP3Red):|#colorLiteral|Color\(hex|\b(?:Color|UIColor)\.(?:red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown|gray|grey|black|white)\b|\.(?:foregroundStyle|foregroundColor|tint|fill|stroke|background)\(\s*\.(?:red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown|gray|black|white)\b/;

describe("Swift colours", () => {
  test("only the palette writes colour values", () => {
    const offending = swiftFiles(swiftRoot)
      .filter((file) => relative(swiftRoot, file) !== paletteFile)
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .flatMap((line, index) =>
            literal.test(line) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
          ),
      );
    expect(offending).toEqual([]);
  });

  test("each palette value matches its global.css token", () => {
    const palette = readFileSync(join(swiftRoot, paletteFile), "utf8");
    const entries = [...palette.matchAll(/rgb\(0x([0-9A-Fa-f]{6})\) \/\/ (light|dark) --color-([\w-]+)/g)];
    expect(entries.length).toBeGreaterThan(10);
    for (const [, hex, variant, name] of entries)
      expect({ name, variant, value: `#${hex?.toLowerCase()}` }).toEqual({
        name,
        variant,
        value: token(variant ?? "", name ?? "") ?? "missing",
      });
  });

  test("the extension and the Watch app compile the palette", () => {
    const plugin = readFileSync(join(root, "modules/workout-activity/app.plugin.js"), "utf8");
    const watch = readFileSync(join(root, "modules/workout-activity/watch-target.js"), "utf8");
    expect(plugin).toContain(`"${paletteFile}"`);
    expect(watch).toContain(`"../${paletteFile}"`);
  });
});
