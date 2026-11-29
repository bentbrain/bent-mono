/**
 * Run Playwright Chromium's software renderer to compare all body variants.
 *
 * From the repo root, pass the JSON produced by export-live.py:
 * bun assets/fitness/pebble/optimize.mjs VARIANTS packages/fitness-contracts/assets/pebble/live-mesh.json
 */
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile, writeFile } from "node:fs/promises";

const [input, output] = process.argv.slice(2);
if (!input || !output)
  throw Error("Pass the exported variants file and the destination mesh.");

const { variants, ...model } = JSON.parse(await readFile(input, "utf8"));
const candidates = Object.fromEntries(
  Object.entries(variants).map(([name, body]) => [name, { ...model, body }]),
);
if (!candidates.reference)
  throw Error("The full-resolution reference is required.");

const bundle = await Bun.build({
  entrypoints: [fileURLToPath(new URL("./measure.ts", import.meta.url))],
  target: "browser",
  format: "iife",
  minify: true,
});
const browser = await chromium.launch({
  channel: "chromium",
  args: [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: await bundle.outputs[0].text() });
  const results = await page.evaluate(
    ({ reference, candidates }) =>
      window.benchmarkPebble(reference, candidates),
    { reference: candidates.reference, candidates },
  );
  console.table(results);
  const selected = results
    .filter((result) => result.changedPixels === 0)
    .sort((a, b) => a.triangles - b.triangles || a.bytes - b.bytes)[0];
  if (!selected) throw Error("No candidate matched the reference.");
  await writeFile(output, JSON.stringify(candidates[selected.name]) + "\n");
  console.log(
    `Selected ${selected.name} with ${selected.triangles} body triangles and no changed pixels.`,
  );
} finally {
  await browser.close();
}
