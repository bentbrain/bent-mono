import postgres from "postgres";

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

/** Runs `work` against the provider checks' database, then closes it. */
export async function withTestDatabase<T>(
  work: (sql: postgres.Sql) => Promise<T>,
): Promise<T> {
  const sql = await testDatabase();
  try {
    return await work(sql);
  } finally {
    await sql.end();
  }
}
