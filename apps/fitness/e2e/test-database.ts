import postgres from "postgres";
import { fencedName } from "../src/server/fence";

/**
 * The database comment that marks a database as one the provider checks
 * may change. Set it once on a database kept for these checks:
 *
 *   COMMENT ON DATABASE <name> IS 'fitness:test-database';
 *
 * Production never carries it.
 */
const marker = "fitness:test-database";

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
  const sql = postgres(url, {
    ssl: local ? false : "verify-full",
    max: 1,
    prepare: false,
    onnotice: () => undefined,
  });
  try {
    const [row] =
      await sql`SELECT shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database') AS marked`;
    if (row?.marked !== marker)
      throw Error(
        `DATABASE_URL names a database that isn't kept for provider checks. Use one set aside for them, marked with COMMENT ON DATABASE <name> IS '${marker}'.`,
      );
    return sql;
  } catch (error) {
    await sql.end();
    throw error;
  }
}

/**
 * The records, receipts and plan proposals tables, as identifiers, under
 * their names for the records contract the database stores.
 */
export async function testTables(sql: postgres.Sql) {
  const [row] =
    await sql`SELECT contract FROM fitness_records_contract WHERE singleton`;
  const stored = typeof row?.contract === "number" ? row.contract : 4;
  return {
    records: sql(fencedName("fitness_records", stored)),
    operations: sql(fencedName("fitness_operations", stored)),
    proposals: sql(fencedName("fitness_plan_proposals", stored)),
  };
}
export type TestTables = Awaited<ReturnType<typeof testTables>>;

/**
 * Runs `work` against the provider checks' database, with its tables'
 * names, then closes it.
 */
export async function withTestDatabase<T>(
  work: (sql: postgres.Sql, tables: TestTables) => Promise<T>,
): Promise<T> {
  const sql = await testDatabase();
  try {
    return await work(sql, await testTables(sql));
  } finally {
    await sql.end();
  }
}
