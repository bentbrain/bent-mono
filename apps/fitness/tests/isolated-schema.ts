/**
 * A Postgres schema of its own for one test run, so suites that prune or
 * count across every owner never touch the shared test database's data.
 * The app's database pool points at the schema between `create` and `drop`.
 * With `database`, the schema is in a database of its own too, for suites
 * that raise the records contract, which refuses while any other schema of
 * the database has Fitness's tables.
 */
import postgres from "postgres";
import { resetDatabaseForTests, setDatabaseForTests } from "../src/server/db";

export function isolatedSchema(prefix: string, { database = false } = {}) {
  const base = process.env.FITNESS_TEST_DATABASE_URL ?? "";
  const id = crypto.randomUUID().replaceAll("-", "");
  const schema = `${prefix}_${id}`;
  const own = base ? new URL(base) : null;
  if (own && database) own.pathname = `/${schema}`;
  const url = own ? new URL(own) : null;
  url?.searchParams.set("search_path", schema);
  const admin = async (statement: string, on = own?.href ?? "") => {
    const sql = postgres(on, { max: 1, onnotice: () => undefined });
    try {
      await sql.unsafe(statement);
    } finally {
      await sql.end();
    }
  };
  let pool: ReturnType<typeof postgres> | undefined;
  return {
    /** The schema's name. */
    schema,
    /** The URL of the database that holds the schema. */
    databaseUrl: own?.href ?? "",
    /** The database URL whose connections use only this schema. */
    url: url?.href ?? "",
    /** The pool the app uses while the schema exists. */
    pool() {
      if (!pool) throw new Error("Create the schema first.");
      return pool;
    },
    async create() {
      if (database) await admin(`CREATE DATABASE ${schema}`, base);
      await admin(`CREATE SCHEMA ${schema}`);
      pool = postgres(url?.href ?? "", {
        max: 3,
        prepare: false,
        onnotice: () => undefined,
      });
      setDatabaseForTests(pool);
    },
    async drop() {
      resetDatabaseForTests();
      await pool?.end();
      if (database)
        await admin(`DROP DATABASE IF EXISTS ${schema} WITH (FORCE)`, base);
      else await admin(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    },
  };
}
