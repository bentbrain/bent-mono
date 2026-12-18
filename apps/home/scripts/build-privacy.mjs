import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Public build output: the deployable Worker and assets in the Cloudflare
// Build Output directory, and vinext's build metadata in dist.
export const publicOutputDirectories = [".cloudflare/output", "dist"];

// Reports whether any file under `directory` contains `text`. A missing
// directory throws, so a moved or absent build output fails the check.
export async function containsText(directory, text) {
  const needle = Buffer.from(text);
  let found = false;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found = (await containsText(path, text)) || found;
    else if (entry.isFile() && (await readFile(path)).includes(needle))
      found = true;
  }
  return found;
}
