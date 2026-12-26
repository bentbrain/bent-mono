import { randomUUID } from "node:crypto";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Replaces a JSON file that only the current user can read. */
export async function writePrivateJson(
  path: string,
  value: unknown,
): Promise<void> {
  const directory = dirname(path);
  const temporaryPath = join(directory, `.${randomUUID()}.tmp`);
  await requirePrivateDirectory(directory);
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporaryPath, path);
}

/**
 * Creates a folder for private files if needed. Refuses one that belongs to
 * someone else or that others can open.
 */
export async function requirePrivateDirectory(
  directory: string,
): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const userId = process.getuid?.();
  if (userId === undefined) {
    // Windows has no owner or mode to check.
    return;
  }
  const { uid, mode } = await stat(directory);
  if (uid !== userId) {
    throw new Error(`${directory} belongs to another user.`);
  }
  if ((mode & 0o077) !== 0) {
    throw new Error(
      `Other users can open ${directory}. Run: chmod 700 "${directory}"`,
    );
  }
}
