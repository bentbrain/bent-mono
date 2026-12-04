import { describe, expect, test } from "bun:test";
import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";

/*
 * The class rules in eslint.config.mjs, run on sample classes: colours come
 * from global.css tokens, and token classes are known and checked for
 * conflicts like Tailwind's own.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: root });

async function rules(className: string) {
  const code = `import { View } from "react-native";\nexport const X = () => <View className="${className}" />;\n`;
  const [result] = await eslint.lintText(code, { filePath: `${root}src/class-probe.tsx` });
  return (result?.messages ?? []).map((message) => message.ruleId);
}

describe("class rules", () => {
  test.each([
    "text-white",
    "bg-red-500!",
    "!text-white",
    "shadow-black/20",
    "border-s-red-500",
    "bg-[#fff]/50",
    "bg-[white]",
    "dark:bg-[rgb(0_0_0)]",
    "[background-color:red]",
    "[border:1px_solid_red]",
    "bg-[RED]",
    "bg-[RGB(255_0_0)]",
    "bg-[linear-gradient(red,blue)]",
    "bg-linear-[45deg,red,blue]",
    "shadow-[0_0_4px_red]",
    "[--accent:#0f0]",
    "bg-[color:var(--color-card)]",
  ])(
    "%s is a colour outside the tokens",
    async (className) => {
      expect(await rules(className)).toContain("better-tailwindcss/no-restricted-classes");
    },
    30_000,
  );

  test.each([
    "bg-card",
    "accent-primary/50",
    "text-foreground!",
    "bg-transparent",
    "bg-[left]",
    "text-[13px]",
    "[border-width:3px]",
    "[border-radius:5px]",
    "[background:url(redirect.png)]",
    "[background:url(red.png)]",
    "[border-width:var(--rail_red,3px)]",
    "[color:var(--color-primary)]",
    "[font-family:Red_Hat_Display]",
    "bg-linear-[45deg,var(--color-card),var(--color-screen)]",
  ])(
    "%s is allowed",
    async (className) => {
      expect(await rules(className)).toEqual([]);
    },
    30_000,
  );

  test("token classes are known and conflict like Tailwind's", async () => {
    expect(await rules("bg-cardx")).toContain("better-tailwindcss/no-unknown-classes");
    expect(await rules("bg-card bg-screen")).toContain("better-tailwindcss/no-conflicting-classes");
  }, 30_000);
});
