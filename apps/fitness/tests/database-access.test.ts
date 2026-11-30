import { expect, test } from "bun:test";
import { fitnessTables, guardedTables } from "../src/server/tables";

/**
 * Every query Fitness's server and scripts make runs in a transaction from
 * src/server/db.ts, whose first statements pin the search_path to
 * Fitness's schema and declare the records contract. Only that file may open a pool, start a transaction or
 * hold a connection; everything else gets a `TransactionSql` from
 * `transaction`, or an opaque `Pool` it can only open transactions on.
 */
const helper = "src/server/db.ts";
const refused: [RegExp, string][] = [
  [/\.begin\s*\(/, "starts a transaction of its own"],
  [/\.reserve\s*\(/, "reserves a connection"],
  [/\bdatabase\(\)/, "queries the pool directly"],
  [/\bdatabase\b.*\bfrom\s+"[^"]*\/db"/, "imports the pool"],
  [/\/db"\)\)\.database\b/, "imports the pool"],
  [/\bpostgres\s*\(/, "opens a pool"],
  [
    /from\s+"postgres"/,
    "imports postgres for more than the TransactionSql type",
  ],
  [/import\s*\(\s*"postgres"\s*\)/, "imports postgres"],
];
const allowed = /^import type \{ TransactionSql \} from "postgres";$/;

async function sources() {
  const files: string[] = [];
  for (const pattern of ["src/**/*.{ts,tsx}", "scripts/**/*.ts"])
    for await (const file of new Bun.Glob(pattern).scan({
      cwd: new URL("..", import.meta.url).pathname,
    }))
      if (file !== helper) files.push(file);
  return files.sort();
}

test("only src/server/db.ts opens pools and transactions", async () => {
  const found: string[] = [];
  const files = await sources();
  expect(files).toContain("src/server/store.ts");
  expect(files).toContain("scripts/contract-raise.ts");
  for (const file of files) {
    const text = await Bun.file(new URL(`../${file}`, import.meta.url)).text();
    text.split("\n").forEach((line, index) => {
      if (allowed.test(line.trim())) return;
      for (const [pattern, reason] of refused)
        if (pattern.test(line)) found.push(`${file}:${index + 1} ${reason}`);
    });
  }
  expect(found).toEqual([]);
});

/**
 * A Fitness table named anywhere but in a double-quoted string, such as
 * the name `relation` or `relationName` qualifies with Fitness's schema.
 */
const bareTable = new RegExp(
  `(?<![\\w."])(${[...fitnessTables].sort((a, b) => b.length - a.length).join("|")})(?![\\w"])`,
);
test("SQL names Fitness's tables only through the schema-qualifying helpers", async () => {
  const found: string[] = [];
  for (const file of await sources()) {
    const text = await Bun.file(new URL(`../${file}`, import.meta.url)).text();
    text.split("\n").forEach((line, index) => {
      const code = line.trim();
      // Comments may name the tables.
      if (/^(\/\/|\/\*|\*)/.test(code)) return;
      if (bareTable.test(code)) found.push(`${file}:${index + 1} ${code}`);
    });
  }
  expect(found).toEqual([]);
});

test("the helper pins the search_path and declares the contract before any other statement", async () => {
  const text = await Bun.file(new URL(`../${helper}`, import.meta.url)).text();
  const begin = text.indexOf(".begin(mode");
  const work = text.indexOf("await work(tx)");
  for (const statement of [
    'SET LOCAL search_path TO "${schema}", pg_catalog, pg_temp',
    "SELECT set_config('fitness.contract', '${declaredContract}', true)",
  ]) {
    const at = text.indexOf(statement);
    expect(at).toBeGreaterThan(begin);
    expect(at).toBeLessThan(work);
  }
  expect(text.match(/\.begin\(/g)).toHaveLength(1);
});

test("Fitness's schema is FITNESS_DATABASE_SCHEMA, a plain lowercase identifier, or public", async () => {
  const { databaseSchema } = await import("../src/server/db");
  const before = process.env.FITNESS_DATABASE_SCHEMA;
  try {
    delete process.env.FITNESS_DATABASE_SCHEMA;
    expect(databaseSchema()).toBe("public");
    process.env.FITNESS_DATABASE_SCHEMA = "fitness_production";
    expect(databaseSchema()).toBe("fitness_production");
    process.env.FITNESS_DATABASE_SCHEMA = "_" + "a".repeat(62);
    expect(databaseSchema()).toHaveLength(63);
    for (const refused of [
      "Fitness",
      "fitness-prod",
      '"public"',
      "public, pg_temp",
      "1fitness",
      "a".repeat(64),
    ]) {
      process.env.FITNESS_DATABASE_SCHEMA = refused;
      expect(() => databaseSchema()).toThrow(
        "FITNESS_DATABASE_SCHEMA must be a lowercase identifier of at most 63 letters, digits and underscores that doesn't start with a digit.",
      );
    }
  } finally {
    if (before === undefined) delete process.env.FITNESS_DATABASE_SCHEMA;
    else process.env.FITNESS_DATABASE_SCHEMA = before;
  }
});

test("schema.sql creates every table the code names, qualified, and guards the listed ones", async () => {
  const text = await Bun.file(new URL("../schema.sql", import.meta.url)).text();
  const created = [
    ...text.matchAll(
      /^\s*CREATE TABLE (?:IF NOT EXISTS )?\{\{schema\}\}\.(\w+) \(/gm,
    ),
  ].map((match) => match[1]);
  expect(created.sort()).toEqual([...fitnessTables].sort());
  const guarded = /FOREACH guarded IN ARRAY ARRAY\[([^\]]+)\]/.exec(text)?.[1];
  expect(
    guarded?.split(",").map((name) => name.trim().replaceAll("'", "")),
  ).toEqual([...guardedTables]);
  // Outside comments, every table schema.sql names is qualified.
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("--")) continue;
    for (const table of fitnessTables)
      expect(line).not.toMatch(new RegExp(`(?<![\\w.'])${table}(?!\\w)`));
  }
});
