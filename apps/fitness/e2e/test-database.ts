import { expect, type Page } from "@playwright/test";
import postgres, { type TransactionSql } from "postgres";
import { Pool, relation } from "../src/server/db";
import { removeOwnerPhotoObjects } from "../src/server/photo-store";

/**
 * The database comment that marks a database as one the provider checks
 * may change. Set it once on a database kept for these checks:
 *
 *   COMMENT ON DATABASE <name> IS 'fitness:test-database';
 *
 * Production never carries it.
 */
const marker = "fitness:test-database";

/** The signed-in synthetic user's ID, for scoping database fixtures. */
export async function ownerId(page: Page) {
  const owner = await page.evaluate(() => {
    const value: unknown = Reflect.get(window, "Clerk");
    const user: unknown =
      value && typeof value === "object" ? Reflect.get(value, "user") : null;
    const id: unknown =
      user && typeof user === "object" ? Reflect.get(user, "id") : null;
    return typeof id === "string" ? id : "";
  });
  expect(owner).not.toBe("");
  return owner;
}

/**
 * Checks the provider configuration, then opens `DATABASE_URL` once the
 * database says it's kept for these checks. Refuses without a Clerk
 * development application, without `DATABASE_URL`, with Vercel's
 * production environment, or when the database isn't marked, before any
 * check changes a row.
 */
export async function testDatabase() {
  if (!process.env.CLERK_SECRET_KEY?.startsWith("sk_test_"))
    throw Error("Provider checks require a Clerk development application.");
  const url = process.env.DATABASE_URL;
  if (!url) throw Error("Provider checks require a test DATABASE_URL.");
  if (process.env.VERCEL_ENV === "production")
    throw Error("Provider checks never run with production settings.");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(
    new URL(url).hostname,
  );
  // The pool the website uses: every query runs in a transaction pinned
  // to Fitness's schema, FITNESS_DATABASE_SCHEMA or public.
  const pool = new Pool(
    postgres(url, {
      ssl: local ? false : "verify-full",
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    }),
  );
  try {
    const [row] = await pool.transaction(
      (sql) =>
        sql`SELECT shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database') AS marked`,
    );
    if (row?.marked !== marker)
      throw Error(
        `DATABASE_URL names a database that isn't kept for provider checks. Use one set aside for them, marked with COMMENT ON DATABASE <name> IS '${marker}'.`,
      );
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

/** Fitness's tables the checks read and change, qualified with its schema. */
function testTables(sql: TransactionSql) {
  return {
    accounts: relation(sql, "fitness_accounts"),
    records: relation(sql, "fitness_records"),
    operations: relation(sql, "fitness_operations"),
    proposals: relation(sql, "fitness_plan_proposals"),
    photos: relation(sql, "fitness_photos"),
    reports: relation(sql, "fitness_illustration_reports"),
  };
}
export type TestTables = ReturnType<typeof testTables>;

/**
 * Runs `work` in one transaction on the provider checks' database, with
 * its tables' names, then closes it.
 */
export async function withTestDatabase<T>(
  work: (sql: TransactionSql, tables: TestTables) => Promise<T>,
): Promise<T> {
  const pool = await testDatabase();
  try {
    return await pool.transaction((sql) => work(sql, testTables(sql)));
  } finally {
    await pool.end();
  }
}

/**
 * Removes everything the provider checks store for these accounts: plan
 * proposals and illustration reports first, since they reference the
 * account, then photos, receipts, records and the account, and then the
 * photos' objects in the development bucket.
 */
export async function removeAccounts(owners: readonly string[]) {
  const pool = await testDatabase();
  try {
    await pool.transaction(async (sql) => {
      const t = testTables(sql);
      // The photos' objects are removed below, once this commits.
      await sql`SELECT set_config('fitness.photo_objects', 'removed', true)`;
      for (const owner of owners) {
        await sql`DELETE FROM ${t.proposals} WHERE owner_id=${owner}`;
        await sql`DELETE FROM ${t.reports} WHERE owner_id=${owner}`;
        await sql`DELETE FROM ${t.photos} WHERE owner_id=${owner}`;
        await sql`DELETE FROM ${t.operations} WHERE owner_id=${owner}`;
        await sql`DELETE FROM ${t.records} WHERE owner_id=${owner}`;
        await sql`DELETE FROM ${t.accounts} WHERE owner_id=${owner}`;
      }
    });
    for (const owner of owners)
      if (!(await removeOwnerPhotoObjects(owner, pool)))
        throw Error(
          "Photos the provider checks uploaded are still in the development bucket. Set the FITNESS_R2_ variables and FITNESS_PHOTOS_BUCKET for the checks, then run them again.",
        );
  } finally {
    await pool.end();
  }
}
