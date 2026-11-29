/**
 * Checks that a Fitness deployment serves every guide picture in this
 * checkout byte for byte: each revision's sheet and thumbnail, earlier
 * revisions that released builds still use, and the plain `<id>.png` files
 * that the earliest builds load. iPhone builds load these from the website,
 * so run it before building and before submitting an iPhone build, and
 * before promoting a website deployment:
 *
 *   node apps/fitness/scripts/check-guide-assets.ts <https origin> [--bypass-env <NAME>]
 *
 * `--bypass-env` names an environment variable holding a Vercel deployment
 * protection bypass token for a candidate that isn't public yet; the token
 * never appears on the command line, and redirects are refused so it can't
 * reach another host.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const [origin, ...rest] = process.argv.slice(2);
if (!origin || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin))
  throw new Error(
    "Name the deployment's HTTPS origin, such as https://fitness.bent.build.",
  );
const headers = new Headers();
const bypassIndex = rest.indexOf("--bypass-env");
if (bypassIndex !== -1) {
  const name = rest[bypassIndex + 1] ?? "";
  const token = process.env[name];
  if (!/^[A-Z][A-Z0-9_]*$/.test(name) || !token)
    throw new Error(
      "--bypass-env names an environment variable holding the token.",
    );
  headers.set("x-vercel-protection-bypass", token);
}

const directory = new URL("../public/exercise-guides/", import.meta.url);
const pictures = [
  ...readdirSync(directory)
    .filter((name) => name.endsWith(".png"))
    .map((name) => name),
  ...readdirSync(new URL("thumbs/", directory))
    .filter((name) => name.endsWith(".jpg"))
    .map((name) => `thumbs/${name}`),
].sort();

const failures: string[] = [];
for (const picture of pictures) {
  const expected = createHash("sha256")
    .update(readFileSync(new URL(picture, directory)))
    .digest("hex");
  const path = `/exercise-guides/${picture}`;
  try {
    const response = await fetch(new URL(path, origin), {
      headers,
      redirect: "error",
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok) failures.push(`${path}: HTTP ${response.status}`);
    else if (createHash("sha256").update(bytes).digest("hex") !== expected)
      failures.push(`${path}: different bytes`);
  } catch (error) {
    failures.push(`${path}: ${String(error)}`);
  }
}
if (failures.length) {
  console.error(`${origin} doesn't serve these guide pictures:`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(`${origin} serves all ${pictures.length} guide pictures.`);
