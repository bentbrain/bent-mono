import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * The widgets, the Live Activity and the Apple Watch app take their colours
 * from FitnessPalette.swift, whose values follow the tokens in global.css.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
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

/**
 * Colour values written in Swift: RGB or white components, colour spaces,
 * literals, hex, or a named hue, including one Swift infers from a colour
 * type, a ternary, a labelled argument or a tuple element. Whole files are scanned, so an initialiser
 * split across lines still counts.
 */
const literal =
  /\b(?:Color|UIColor)\(\s*(?:\.(?:sRGB|sRGBLinear|displayP3)\s*,|(?:red|white|hue|displayP3Red)\s*:)|#colorLiteral|\bColor\(\s*hex|\b(?:Color|UIColor)\.(?:red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown|gray|grey|black|white)\b|\.(?:foregroundStyle|foregroundColor|tint|fill|stroke|background)\(\s*\.(?:red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown|gray|black|white)\b|(?::\s*(?:Color|UIColor)\s*=|[?:])\s*\.(?:red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown|gray|grey|black|white)\b|,\s*\.(?:red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown|gray|grey|black|white)\s*\)/g;

/** Each colour value in `source`, with its line number. */
function colourValues(source: string) {
  return [...source.matchAll(literal)].map((match) => ({
    line: source.slice(0, match.index).split("\n").length,
    text: match[0],
  }));
}

describe("Swift colours", () => {
  test("the check finds colour values however they are written", () => {
    const examples = [
      "Color(red: 1, green: 0, blue: 0)",
      "let a = Color(\n  red: 0.2,\n  green: 0.4,\n  blue: 0.6\n)",
      "Color(.sRGB, red: 1, green: 1, blue: 1, opacity: 1)",
      "Color(.displayP3, white: 0.5)",
      "UIColor(red: 1, green: 1, blue: 1, alpha: 1)",
      "Color(white: 0.1)",
      "Color.blue",
      ".foregroundStyle(.white)",
      "#colorLiteral(red: 1, green: 1, blue: 1, alpha: 1)",
      "let accent: Color = .red",
      ".foregroundStyle(warning ? .orange : .secondary)",
      ".tint(color: .green)",
      'return ("Paused", .orange)',
    ];
    for (const example of examples)
      expect({ example, found: colourValues(example).length }).toEqual({ example, found: 1 });
    expect(colourValues("Color.primary\nFitnessPalette.volt\nColor(uiColor: .label)")).toEqual([]);
    expect(colourValues("let x = 1\nlet y = Color(\n  red: 1, green: 0, blue: 0)")[0]?.line).toBe(2);
  });

  test("only the palette writes colour values", () => {
    const offending = swiftFiles(swiftRoot)
      .filter((file) => relative(swiftRoot, file) !== paletteFile)
      .flatMap((file) =>
        colourValues(readFileSync(file, "utf8")).map(
          ({ line, text }) => `${relative(root, file)}:${line}: ${text.replace(/\s+/g, " ")}`,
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
