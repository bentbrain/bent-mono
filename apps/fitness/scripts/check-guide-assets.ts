/**
 * Checks that a Fitness deployment serves every guide sheet and thumbnail at
 * its revision path with the reviewed bytes. iPhone builds load these paths
 * from the website, so run it before submitting a build and before promoting
 * a website deployment, including a rollback:
 *
 *   node apps/fitness/scripts/check-guide-assets.ts <origin> [--header "Name: value"]...
 *
 * `--header` adds a request header, such as a deployment protection bypass
 * for a candidate that isn't public yet.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  guideImagePath,
  guides,
  guideThumbPath,
} from "../../../packages/fitness-contracts/src/guides.ts";

const [origin, ...rest] = process.argv.slice(2);
if (!origin || !/^https?:\/\/[^/]+$/.test(origin))
  throw new Error(
    "Name the deployment origin, such as https://fitness.bent.build.",
  );
const headers = new Headers();
rest.forEach((value, index) => {
  if (rest[index - 1] !== "--header") return;
  const split = value.indexOf(":");
  if (split < 1) throw new Error(`${value} isn't a "Name: value" header.`);
  headers.set(value.slice(0, split).trim(), value.slice(split + 1).trim());
});

const failures: string[] = [];
for (const guide of guides) {
  const record = JSON.parse(
    readFileSync(
      new URL(`../guide-sources/${guide.id}.json`, import.meta.url),
      "utf8",
    ),
  ) as { checksums: { illustration: string; thumbnail: string } };
  for (const [path, expected] of [
    [guideImagePath(guide.id), record.checksums.illustration],
    [guideThumbPath(guide.id), record.checksums.thumbnail],
  ] as const) {
    const response = await fetch(new URL(path, origin), { headers });
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (!response.ok) failures.push(`${path}: HTTP ${response.status}`);
    else if (actual !== expected) failures.push(`${path}: different bytes`);
  }
}
if (failures.length) {
  console.error(`${origin} doesn't serve these guide pictures:`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(`${origin} serves all ${guides.length * 2} guide pictures.`);
