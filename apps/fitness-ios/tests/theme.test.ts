import { describe, expect, test } from "bun:test";

const css = await Bun.file(new URL("../global.css", import.meta.url)).text();
const webCss = await Bun.file(new URL("../../fitness/src/styles.css", import.meta.url)).text();

/** The value a colour token has in the light or dark block of global.css. */
function token(variant: "light" | "dark", name: string) {
  const block = new RegExp(`@variant ${variant} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  return new RegExp(`--color-${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();
}

/** The website's tokens: light values in :root, dark values in its `@variant dark` block. */
const webRoot = /:root\s*\{([\s\S]*?)\n\}/.exec(webCss)?.[1] ?? "";
const webDark = /@variant dark \{([^}]*)\}/.exec(webRoot)?.[1] ?? "";
const webLight = webRoot.replace(/@variant dark \{[^}]*\}/, "").replace(/@media[^{]*\{[^}]*\}/g, "");

function webToken(variant: "light" | "dark", name: string) {
  const find = (block: string) => new RegExp(`(?:^|\\s)--${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();
  return variant === "dark" ? (find(webDark) ?? find(webLight)) : find(webLight);
}

/** iPhone token → website token with the same role. */
const shared: Record<string, string> = {
  screen: "background",
  card: "card",
  "card-alt": "muted",
  foreground: "foreground",
  "foreground-secondary": "secondary-foreground",
  "foreground-muted": "muted-foreground",
  border: "border",
  "border-strong": "border-strong",
  primary: "emphasis",
  "primary-strong": "emphasis-hover",
  "primary-foreground": "emphasis-foreground",
  "primary-soft": "accent",
  "primary-line": "accent-border",
  chart: "chart-1",
  volt: "volt",
  "volt-foreground": "volt-foreground",
  ink: "ink",
  "ink-foreground": "ink-foreground",
  "ink-muted": "ink-muted",
  "ink-border": "ink-border",
  "meter-track": "meter-track",
  "meter-fill": "meter-fill",
  pending: "pending",
  done: "done",
  "done-foreground": "done-soft-foreground",
  "on-done": "done-foreground",
  "done-soft": "done-soft",
  "done-border": "done-border",
  missed: "missed",
  "missed-foreground": "missed-soft-foreground",
  "on-missed": "missed-foreground",
  "missed-soft": "missed-soft",
  "missed-border": "missed-border",
  danger: "destructive",
  "run-warmup": "run-warmup",
  "run-recovery": "run-recovery",
  "run-easy": "run-easy",
  "run-tempo": "run-tempo",
  "run-fast": "run-fast",
  "run-other": "run-other",
};

type Variant = "light" | "dark";
const variants: readonly Variant[] = ["light", "dark"];

describe("theme", () => {
  test("light and dark use the Chalk & Volt Fitness palette", () => {
    expect(token("light", "primary")).toBe("#141612");
    expect(token("light", "primary-foreground")).toBe("#c8f53b");
    expect(token("light", "screen")).toBe("#f4f4f0");
    expect(token("light", "volt")).toBe("#c8f53b");
    expect(token("light", "ink")).toBe("#141612");
    expect(token("dark", "primary")).toBe("#c8f53b");
    expect(token("dark", "primary-foreground")).toBe("#141612");
    expect(token("dark", "screen")).toBe("#0b0c09");
    expect(token("dark", "volt")).toBe("#c8f53b");
  });

  for (const variant of variants)
    test(`${variant} tokens match the website's`, () => {
      for (const [ios, web] of Object.entries(shared)) {
        expect({ ios, web, value: token(variant, ios) }).toEqual({ ios, web, value: webToken(variant, web) });
      }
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
