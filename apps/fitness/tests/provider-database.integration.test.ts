import { afterAll, beforeAll, expect, test } from "bun:test";
import postgres from "postgres";
import { applySchema } from "./apply-schema";
import { isolatedSchema } from "./isolated-schema";
import {
  removeAccounts,
  testDatabase,
  withTestDatabase,
} from "../e2e/test-database";
import { raiseStored } from "../scripts/contract-raise";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
// A database of its own, marked for the provider checks, with Fitness in a
// schema other than public and another installation in public.
const isolated = isolatedSchema("fitness_provider", { database: true });
const settings = [
  "DATABASE_URL",
  "FITNESS_DATABASE_SCHEMA",
  "CLERK_SECRET_KEY",
  "VERCEL_ENV",
] as const;
const previous = Object.fromEntries(
  settings.map((name) => [name, process.env[name]]),
);
const owner = "user_provider_synthetic";
let admin: ReturnType<typeof postgres>;
/** The owner's rows in each schema's records table. */
const records = async (schema: string) =>
  Number(
    (
      await admin.unsafe(
        `SELECT count(*)::int AS rows FROM ${schema}.fitness_records WHERE owner_id = $1`,
        [owner],
      )
    )[0]?.rows,
  );

beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  admin = postgres(isolated.databaseUrl, { max: 1, onnotice: () => undefined });
  await applySchema(isolated.pool());
  await admin.unsafe("SET search_path TO public");
  await applySchema(admin);
  for (const schema of [isolated.schema, "public"])
    await admin.unsafe(`
      INSERT INTO ${schema}.fitness_accounts(owner_id) VALUES ('${owner}');
      INSERT INTO ${schema}.fitness_records(owner_id, id, revision, data)
        VALUES ('${owner}', gen_random_uuid(), 1, '{"kind":"weight","date":"2026-11-20","kg":80}')`);
  Object.assign(process.env, {
    DATABASE_URL: isolated.databaseUrl,
    FITNESS_DATABASE_SCHEMA: isolated.schema,
    CLERK_SECRET_KEY: "sk_test_" + "synthetic",
  });
  delete process.env.VERCEL_ENV;
});
afterAll(async () => {
  if (!configured) return;
  for (const name of settings) {
    const value = previous[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await admin.end();
  await isolated.drop();
});

test.skipIf(!configured)(
  "the provider checks' setup, fixtures and cleanup use Fitness's configured schema, and only on a marked database",
  async () => {
    await expect(testDatabase()).rejects.toThrow(
      "isn't kept for provider checks",
    );
    await admin.unsafe(
      `COMMENT ON DATABASE ${isolated.schema} IS 'fitness:test-database'`,
    );
    // Fixtures and reads name the configured schema's tables.
    expect(
      await withTestDatabase(async (sql, t) => {
        const [row] =
          await sql`SELECT count(*)::int AS rows FROM ${t.records} WHERE owner_id=${owner}`;
        return row?.rows;
      }),
    ).toBe(1);
    // The raise the navigation checks run raises the configured schema.
    const pool = await testDatabase();
    try {
      expect(await raiseStored(pool, 5, null)).toEqual({ before: 4, after: 5 });
    } finally {
      await pool.end();
    }
    const contract = async (schema: string) =>
      (
        await admin.unsafe(
          `SELECT contract FROM ${schema}.fitness_records_contract`,
        )
      )[0]?.contract;
    expect(await contract(isolated.schema)).toBe(5);
    expect(await contract("public")).toBe(4);
    // Cleanup removes the account from the configured schema only.
    await removeAccounts([owner]);
    expect(await records(isolated.schema)).toBe(0);
    expect(await records("public")).toBe(1);
  },
);
