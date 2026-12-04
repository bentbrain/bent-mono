// Fitness is styled with Tailwind classes. src/styles.css holds the Tailwind
// import, theme tokens and base layer, and is the only stylesheet the app has.
import { spawnSync } from "node:child_process";
import extensions from "../eslint-rules/stylesheet-extensions.json";

const allowed = new Set(["src/styles.css"]);
const stylesheet = new RegExp(`\\.(?:${extensions.join("|")})$`);
const files = spawnSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "--", "."],
  { encoding: "utf8" },
);
if (files.status !== 0) {
  console.error(files.stderr);
  process.exit(1);
}
const extra = files.stdout
  .split("\n")
  .filter((file) => stylesheet.test(file))
  .filter((file) => !allowed.has(file));
if (extra.length) {
  console.error(
    `Style with Tailwind classes. src/styles.css is the only stylesheet; remove:\n${extra.map((file) => `  ${file}`).join("\n")}`,
  );
  process.exit(1);
}
