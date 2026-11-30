import { type Pool, processPool, relationName } from "../src/server/db";
import { fitnessTables } from "../src/server/tables";
import { lockBusy } from "./contract-raise";
import { schemaSql } from "./schema-sql";

type Retry = {
  attempts?: number;
  wait?: (ms: number) => Promise<void>;
  /** How long any statement waits for a lock before the attempt rolls back. */
  lockTimeoutMs?: number;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Applies schema.sql to Fitness's schema on `pool`, in one transaction.
 * It first locks every Fitness table that exists, all at once and without
 * waiting, so it never holds one table while waiting for another that a
 * load or save holds; while any is in use, the transaction rolls back and
 * runs again after a growing pause, up to `attempts` times. Every
 * statement after that waits at most `lockTimeoutMs` for a lock. Refuses a
 * schema the database lacks.
 */
export async function migrate(
  pool: Pool,
  { attempts = 20, wait = sleep, lockTimeoutMs = 2000 }: Retry = {},
) {
  const template = await schemaSql(pool.schema);
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.transaction(async (tx) => {
        await tx.unsafe(
          `SET LOCAL lock_timeout = '${Math.max(1, Math.floor(lockTimeoutMs))}ms'`,
        );
        const [row] = await tx`SELECT current_schema() AS schema`;
        if (row?.schema !== pool.schema)
          throw new Error(
            `The database has no schema named ${pool.schema}. Create it, or set FITNESS_DATABASE_SCHEMA to the schema that holds Fitness's tables.`,
          );
        const existing = await tx`
          SELECT c.relname AS name
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ${pool.schema}
            AND c.relkind = 'r'
            AND c.relname = ANY(${[...fitnessTables]}::text[])`;
        const names = fitnessTables.filter((table) =>
          existing.some((found) => found.name === table),
        );
        if (names.length)
          await tx.unsafe(
            `LOCK TABLE ${names.map((table) => relationName(tx, table)).join(", ")} IN ACCESS EXCLUSIVE MODE NOWAIT`,
          );
        // schema.sql qualifies every table, index, function and trigger
        // with Fitness's schema.
        await tx.unsafe(template);
      });
      return;
    } catch (error) {
      if (!lockBusy(error) || attempt >= attempts) throw error;
      await wait(Math.min(2000, 25 * 2 ** attempt) * (0.5 + Math.random() / 2));
    }
  }
}

if (import.meta.main) {
  if (!process.env.DATABASE_URL)
    throw new Error("Set the dedicated fitness database URL.");
  const pool = processPool();
  try {
    await migrate(pool);
    console.log(`Fitness schema ready in ${pool.schema}.`);
  } finally {
    await pool.end();
  }
}
