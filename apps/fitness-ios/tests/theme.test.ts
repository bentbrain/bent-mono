import { describe, expect, test } from "bun:test";

const css = await Bun.file(new URL("../global.css", import.meta.url)).text();
const webCss = await Bun.file(new URL("../../fitness/src/styles.css", import.meta.url)).text();

/** The value a colour token has in the light or dark block of global.css. */
function token(variant: "light" | "dark", name: string) {
  const block = new RegExp(`@variant ${variant} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  return new RegExp(`--color-${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();
}

function webToken(name: string) {
  const root = /:root\s*\{([^}]*)\}/.exec(webCss)?.[1] ?? "";
  return new RegExp(`--${name}:\\s*([^;]+);`).exec(root)?.[1]?.trim();
}

describe("theme", () => {
  test("light and dark use the Chalk & Volt Fitness palette and match the website", () => {
    expect(token("light", "primary")).toBe("#141612");
    expect(token("light", "primary-foreground")).toBe("#c8f53b");
    expect(token("light", "screen")).toBe("#f4f4f0");
    expect(token("dark", "primary")).toBe("#c8f53b");
    expect(token("dark", "primary-foreground")).toBe("#11130e");
    expect(token("dark", "screen")).toBe("#0b0c09");

    expect(webToken("accent")).toBe(token("light", "primary"));
    expect(webToken("accent-foreground")).toBe(token("light", "primary-foreground"));
    expect(webToken("bg")).toBe(token("light", "screen"));
    expect(webToken("chart")).toBe(token("light", "chart"));
  });

  test("light and dark define the same tokens", () => {
    const names = (variant: "light" | "dark") =>
      [...(new RegExp(`@variant ${variant} \\{([^}]*)\\}`).exec(css)?.[1] ?? "").matchAll(/--color-([a-z-]+):/g)]
        .map((match) => match[1])
        .sort();
    expect(names("dark")).toEqual(names("light"));
    expect(names("light").length).toBeGreaterThan(20);
  });
});
