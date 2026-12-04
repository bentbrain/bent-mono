import {
  type Pool,
  processPool,
  relation,
  relationName,
} from "../src/server/db";
import { fitnessTables } from "../src/server/tables";
import {
  healthSessionTagColumn,
  photoObjectColumns,
  proposalDetailsColumn,
} from "../src/server/contract";
import {
  lockBusy,
  RaiseRefused,
  requireCurrentReleaseMain,
  storedContract,
  storeNonce,
} from "./contract-raise";
import { fitnessProduction, sampleContract } from "./records-contract";
import { schemaSql } from "./schema-sql";

type Retry = {
  attempts?: number;
  wait?: (ms: number) => Promise<void>;
  /** How long any statement waits for a lock before the attempt rolls back. */
  lockTimeoutMs?: number;
};
type MigrationTarget = Awaited<ReturnType<typeof storedContract>> & {
  nonce: string;
  beforeCommit?: () => Promise<void>;
};
class MigrationRefused extends Error {}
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
  target?: MigrationTarget,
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
        if (target) {
          const [confirmed] = await tx`
            SELECT 1 FROM ${relation(tx, "fitness_records_contract")}
            WHERE singleton AND database_id = ${target.database}
              AND contract = ${target.contract} AND raise_nonce = ${target.nonce}`;
          if (!confirmed)
            throw new MigrationRefused(
              "The verified production database changed before migration.",
            );
        }
        // schema.sql qualifies every table, index, function and trigger
        // with Fitness's schema.
        await tx.unsafe(template);
        const [schema] =
          await tx`SELECT ${healthSessionTagColumn(tx)} AS health_ready, ${proposalDetailsColumn(tx)} AS proposals_ready, ${photoObjectColumns(tx)} AS photos_ready`;
        if (schema?.health_ready !== true)
          throw new MigrationRefused(
            "Fitness's Health sample session column must allow a UUID or null.",
          );
        if (schema?.proposals_ready !== true)
          throw new MigrationRefused(
            "Fitness's proposal details column must allow JSONB or null.",
          );
        if (schema?.photos_ready !== true)
          throw new MigrationRefused(
            "Fitness's photos must allow an object key or bytes, with a queue for removed objects.",
          );
        await target?.beforeCommit?.();
      });
      return;
    } catch (error) {
      if (!lockBusy(error) || attempt >= attempts) throw error;
      await wait(Math.min(2000, 25 * 2 ** attempt) * (0.5 + Math.random() / 2));
    }
  }
}

/** Proves the production deployment reads this database before any schema change. */
export async function migrateProduction(
  pool: Pool,
  fetcher?: Parameters<typeof sampleContract>[1],
  beforeCommit?: () => Promise<void>,
) {
  const stored = await storedContract(pool);
  const before = await sampleContract(fitnessProduction, fetcher);
  if (!before.ok) throw new MigrationRefused(before.fact);
  const reportsTarget = (range: typeof before.range) =>
    range.deployment !== null &&
    range.database === stored.database &&
    range.schema === stored.schema &&
    range.minimum === stored.contract;
  if (!reportsTarget(before.range))
    throw new MigrationRefused(
      "Fitness production reports a different database, schema or stored contract.",
    );
  const nonce = crypto.randomUUID();
  await storeNonce(pool, nonce);
  const verified = await sampleContract(fitnessProduction, fetcher);
  if (!verified.ok) throw new MigrationRefused(verified.fact);
  if (
    !reportsTarget(verified.range) ||
    verified.range.deployment !== before.range.deployment ||
    verified.range.nonce !== nonce
  )
    throw new MigrationRefused(
      "Fitness production did not confirm this database's migration check value.",
    );
  await migrate(pool, {}, { ...stored, nonce, beforeCommit });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const production = args.length === 1 && args[0] === "--production";
  if (args.length && !production)
    throw new Error("Usage: bun run db:migrate [--production]");
  let pool: Pool | undefined;
  try {
    if (!process.env.DATABASE_URL)
      throw new MigrationRefused("Set the dedicated Fitness database URL.");
    pool = processPool();
    if (production) {
      const sha = process.env.RELEASE_SHA;
      if (!sha)
        throw new MigrationRefused(
          "Run the production migration from Deploy Fitness Database.",
        );
      await migrateProduction(pool, undefined, () =>
        requireCurrentReleaseMain(sha),
      );
    } else await migrate(pool);
    console.log(
      production
        ? "Fitness production schema ready."
        : `Fitness schema ready in ${pool.schema}.`,
    );
  } catch (error) {
    if (!production) throw error;
    console.error(
      error instanceof MigrationRefused || error instanceof RaiseRefused
        ? error.message
        : "Fitness production migration failed.",
    );
    process.exitCode = 1;
  } finally {
    if (production) await pool?.end().catch(() => undefined);
    else await pool?.end();
  }
}
