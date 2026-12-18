import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// `cf d1 migrations list` prints the unapplied migration files as a JSON array.
export function hasNoPendingMigrations(output) {
  let pending;
  try {
    pending = JSON.parse(output);
  } catch {
    return false;
  }
  return Array.isArray(pending) && pending.length === 0;
}

export function configuredDatabaseId(config, binding) {
  const entry = config?.worker?.env?.[binding];
  if (
    !entry ||
    typeof entry !== "object" ||
    entry.type !== "d1" ||
    typeof entry.id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      entry.id,
    )
  )
    throw new Error(
      `D1 binding ${binding} with a database ID is required in cloudflare.config.ts.`,
    );
  return entry.id;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.length !== 3 || !/^[A-Z][A-Z0-9_]*$/.test(process.argv[2]))
    throw new Error("Provide the configured D1 binding name.");
  let config;
  try {
    config = (await import(pathToFileURL(resolve("cloudflare.config.ts")).href))
      .default;
  } catch {
    throw new Error(
      "Unable to verify pending D1 migrations. No migration or deployment was performed.",
    );
  }
  const databaseId = configuredDatabaseId(config, process.argv[2]);
  let output;
  try {
    output = execFileSync(
      "bun",
      ["x", "cf", "d1", "migrations", "list", databaseId],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
        maxBuffer: 1024 * 1024,
      },
    );
  } catch {
    throw new Error(
      "Unable to verify pending D1 migrations. No migration or deployment was performed.",
    );
  }
  if (!hasNoPendingMigrations(output))
    throw new Error(
      "Pending or unrecognized migrations require a separately approved release procedure.",
    );
  console.log("No pending D1 migrations.");
}
