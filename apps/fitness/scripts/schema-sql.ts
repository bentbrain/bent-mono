import { readFile } from "node:fs/promises";

/**
 * schema.sql for Fitness's schema `schema`: every table, index, function
 * and trigger it names is qualified with that schema, written in place of
 * `{{schema}}`.
 */
export async function schemaSql(schema: string) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema))
    throw new Error("Fitness's schema must be a lowercase identifier.");
  const template = await readFile(
    new URL("../schema.sql", import.meta.url),
    "utf8",
  );
  return template.replaceAll("{{schema}}", `"${schema}"`);
}
