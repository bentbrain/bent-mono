import { z } from "zod";
import type { TransactionSql } from "postgres";
import { appContract } from "@bent/fitness-contracts";
import { mutationSchema } from "@bent/fitness-contracts/domain";
import { proposalPageVersion } from "@bent/fitness-contracts/proposal";
import {
  databaseSchema,
  relation,
  relationName,
  schemaIn,
  transaction,
} from "./db";
import {
  ContractAhead,
  ContractUnavailable,
  ReaderOutdated,
} from "./contract-errors";
import { pageOutdatedMessage } from "../page-outdated";
/**
 * The oldest records contract (`X-Fitness-Contract`) Fitness serves. It is
 * held in the database (`fitness_records_contract`), so every deployment
 * that shares it serves the same records. Raise it when stored data starts
 * using a shape that older iPhone builds refuse, once a build that reads it
 * is available. Until then, saves that need a newer contract are refused,
 * so every stored record stays readable by the builds Fitness serves. It
 * never goes down: records saved under a higher minimum may need it. A
 * deployment refuses records while the stored contract is newer than it
 * understands, or while the database holds none.
 *
 * Contract 2 stores carbs, fat and fibre and the nutrients settings track.
 * Contract 3 stores load types on exercises outside the catalogue and the
 * planning profile. Contract 4 stores exercises an assistant writes for the
 * account and the links from those switched to a catalogue entry.
 *
 * Contract 5 stores routines, dated plans, links and workouts that use the
 * catalogue exercises contract 5 added. Both apps record their barbell,
 * machine, cable and bodyweight loads and show their guides, including
 * guides without an illustration. While Fitness stores contract 4, both
 * apps keep those exercises out of the routine editor and out of the
 * switch from a written exercise, and assistants aren't offered them.
 *
 * To raise the contract to 5, follow "Raising the records contract" in
 * apps/fitness/README.md: release the website that understands 5 and the
 * iPhone build that declares it, then run
 * `bun run contract:raise 5 --testflight-build <number>`.
 *
 * Every transaction declares the contract its code understands, and the
 * write guard in schema.sql refuses writes to the tables a contract shapes
 * (src/server/tables.ts lists them) from code that declares an older
 * contract than the stored one, or declares none, which counts as 4. Code
 * that doesn't support the stored contract can't change those records;
 * deployments that support it keep serving.
 */
/** The highest records contract this deployment understands. */
export const highestAppContract = appContract;
/**
 * The lowest minimum this deployment serves. Its pages and every app build
 * it serves read at least this contract.
 */
const lowestAppContract = 4;
let override: number | undefined;
export { ContractAhead, ContractUnavailable, ReaderOutdated };
/**
 * The minimum this deployment serves for a stored contract: at least the
 * lowest it handles. Refuses a stored contract newer than it understands.
 */
export function servedContract(stored: number) {
  if (stored > highestAppContract) throw new ContractAhead();
  return Math.max(lowestAppContract, stored);
}
const storedRow = z.object({ contract: z.number().int().positive() });
/** The stored records contract and the minimum served. */
export type Stored = { stored: number; minimum: number };
const readInTransaction = new WeakMap<TransactionSql, Promise<Stored>>();
async function readStored(sql: TransactionSql, lock = true): Promise<Stored> {
  const [row] = lock
    ? await sql`SELECT contract FROM ${relation(sql, "fitness_records_contract")} WHERE singleton AND contract >= ${relation(sql, "fitness_contract_floor")}() FOR SHARE`
    : await sql`SELECT contract FROM ${relation(sql, "fitness_records_contract")} WHERE singleton AND contract >= ${relation(sql, "fitness_contract_floor")}()`;
  if (!row) throw new ContractUnavailable();
  const stored = storedRow.parse(row).contract;
  const served = servedContract(stored);
  return { stored, minimum: override ?? served };
}
/**
 * The stored records contract, read once per transaction. It holds a
 * shared lock on the stored value until the transaction ends, so a raise
 * waits for every load and save that read the value before it, and none of
 * them sees a raise part way through. Refuses when the database holds no
 * contract, or a newer one than this deployment understands.
 */
export function storedContract(sql: TransactionSql): Promise<Stored> {
  let read = readInTransaction.get(sql);
  if (!read) {
    read = readStored(sql);
    readInTransaction.set(sql, read);
  }
  return read;
}
/**
 * The stored records contract in a read-only transaction, which can't take
 * the shared lock and writes nothing.
 */
export function storedContractReadOnly(sql: TransactionSql) {
  return readStored(sql, false);
}
/**
 * The oldest records contract Fitness serves now. In a transaction it is
 * read as `storedContract` reads it. Without one it is read in a read-only
 * transaction of its own that takes no lock, so it answers at once while a
 * raise holds the stored contract, with the value from before the raise
 * until it commits. Callers without a transaction use it only to answer
 * early: every load and save reads the stored contract again under its
 * lock.
 */
export async function minimumAppContract(sql?: TransactionSql) {
  const stored = sql
    ? await storedContract(sql)
    : await transaction((tx) => readStored(tx, false), { mode: "read only" });
  return stored.minimum;
}
/**
 * The lowest minimum Fitness serves, without reading the database: every
 * page and build it serves reads at least this contract.
 */
export function leastAppContract() {
  return override ?? lowestAppContract;
}
/** Throws `ReaderOutdated` unless `reader` is at least `minimum`. */
export function requireReader(reader: number | undefined, minimum: number) {
  if (reader !== undefined && reader < minimum) throw new ReaderOutdated();
}
const contract = z.number().int().positive();
/** Pages from releases before the records contract was sent call with nothing. */
export const pageLoad = z.object({ contract }).strict().optional();
const proposalVersion = z.literal(proposalPageVersion).optional();
export const proposalPageLoad = pageLoad
  .unwrap()
  .extend({ proposalVersion })
  .optional();
/**
 * A page's save: the change, the contract the page reads and the account
 * the change was queued for. Pages from earlier releases sent the change
 * by itself, or without the account.
 */
export const pageSave = z.union([
  mutationSchema.transform((request) => ({
    request,
    contract: undefined,
    owner: undefined,
  })),
  z
    .object({
      request: mutationSchema,
      contract,
      owner: z.string().min(1).max(200).optional(),
    })
    .strict(),
]);
/** Thrown for a save queued for another account than the one signed in. */
export class OtherAccount extends Error {
  constructor() {
    super(
      "This change was made in another account, so it wasn't saved. It stays in this browser until that account signs in here.",
    );
  }
}
/**
 * Refuses a page's save queued for `queuedFor` while `owner` is signed in.
 * Pages that don't name the account are accepted, as before.
 */
export function requireQueuedFor(owner: string, queuedFor: string | undefined) {
  if (queuedFor !== undefined && queuedFor !== owner) throw new OtherAccount();
}
/**
 * The records contract a website page reads. Each page sends the contract
 * it was built with; pages from releases that sent none read contract 4.
 * An older page would show records that use newer fields the wrong way, so
 * it reloads first.
 */
export function pageContract(contract: number | undefined) {
  return contract ?? 4;
}
/** Thrown for a page older than the minimum contract. */
export class PageOutdated extends Error {
  constructor() {
    super(pageOutdatedMessage);
  }
}
/** Runs `work`, replacing `ReaderOutdated` with `PageOutdated`. */
export async function forPage<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ReaderOutdated) throw new PageOutdated();
    throw error;
  }
}
/** A decision on a plan proposal, with the page's contract when it sends one. */
export const pageDecision = z.discriminatedUnion("decision", [
  z
    .object({
      id: z.uuid(),
      decision: z.literal("accepted"),
      reviewedRevision: z.number().int().nonnegative(),
      contract: contract.optional(),
      proposalVersion,
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      decision: z.literal("dismissed"),
      contract: contract.optional(),
      proposalVersion,
    })
    .strict(),
]);
/**
 * Serves `value` as the minimum contract in place of the stored one, or
 * with nothing, serves the stored one again, for tests.
 */
export function setMinimumAppContractForTests(value?: number) {
  override = value;
}
const statusRow = z.object({
  contract: z.number().int().positive(),
  database_id: z.uuid(),
  raise_nonce: z.uuid().nullable(),
});
/**
 * Whether the role Fitness connects as has every privilege loads and saves
 * need, checked without taking a lock: using Fitness's schema, reading the
 * stored contract `FOR SHARE`, which needs UPDATE on one of its columns,
 * locking the account `FOR UPDATE` after adding it, and reading and writing
 * the records, receipts, plan proposals and Apple Health samples, and
 * storing, reading and removing equipment photos. A grant of
 * UPDATE on the contract's `singleton` column alone is enough, so the role
 * needn't be able to change the stored contract.
 */
async function loadsAndSavesGranted(sql: TransactionSql) {
  const all = ["SELECT", "INSERT", "UPDATE", "DELETE"];
  const needed: [string, string[]][] = [
    ["fitness_records_contract", ["SELECT"]],
    ["fitness_accounts", ["SELECT", "INSERT", "UPDATE"]],
    ["fitness_account_deletions", ["SELECT"]],
    ["fitness_pending_clerk_deletions", ["SELECT"]],
    ["fitness_records", all],
    ["fitness_operations", all],
    ["fitness_plan_proposals", all],
    ["fitness_health_samples", ["SELECT", "INSERT", "UPDATE"]],
    ["fitness_illustration_reports", ["SELECT", "INSERT", "UPDATE"]],
    // Uploads add photo rows and removing a photo deletes its row.
    ["fitness_photos", ["SELECT", "INSERT", "DELETE"]],
    // Uploads reserve their objects, removing a photo or erasing an
    // account queues the photo's object, and uploads record the bucket.
    ["fitness_pending_photo_deletions", all],
    ["fitness_photo_bucket", ["SELECT", "INSERT"]],
  ];
  const tables = needed.flatMap(([table, privileges]) =>
    privileges.map(() => relationName(sql, table)),
  );
  const privileges = needed.flatMap(([, privileges]) => privileges);
  const [row] = await sql`
    SELECT has_schema_privilege(current_user, ${schemaIn(sql)}, 'USAGE')
      AND has_any_column_privilege(current_user, ${relationName(sql, "fitness_records_contract")}, 'UPDATE')
      AND bool_and(has_table_privilege(current_user, t.name, t.privilege)) AS granted
    FROM unnest(${tables}::text[], ${privileges}::text[]) AS t(name, privilege)`;
  return row?.granted === true;
}
/**
 * The schema can group demand, keep Health session tags, track MCP entry
 * ownership, find receipts to compact by index and keep photos in the
 * photo bucket.
 */
async function schemaReady(sql: TransactionSql) {
  const proposals = relationName(sql, "fitness_plan_proposals");
  const demand = relationName(sql, "fitness_custom_exercise_demand");
  const records = relationName(sql, "fitness_records");
  const [row] = await sql`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = pg_catalog.to_regclass(${proposals})
        AND attname = 'custom_exercise_movements'
        AND atttypid = 'jsonb'::regtype AND NOT attisdropped
    ) AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = pg_catalog.to_regclass(${records})
        AND attname = 'mcp_connection'
        AND atttypid = 'text'::regtype AND NOT attisdropped AND NOT attnotnull
    ) AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = pg_catalog.to_regclass(${demand})
        AND tgname = 'fitness_custom_exercise_demand_movement'
        AND tgenabled = 'A' AND tgnargs = 1
    ) AND ${healthSessionTagColumn(sql)} AND ${proposalDetailsColumn(sql)}
      AND ${receiptIndexes(sql)} AND ${photoObjectColumns(sql)} AS ready`;
  return row?.ready === true;
}

/**
 * The partial indexes that keep receipt compaction and undo lookups to the
 * receipts they need, built and valid on the receipts table.
 */
function receiptIndexes(sql: TransactionSql) {
  const operations = relationName(sql, "fitness_operations");
  const names = [
    "fitness_operations_records",
    "fitness_operations_results",
    "fitness_operations_undo",
    "fitness_operations_undo_markers",
  ].map((name) => relationName(sql, name));
  return sql`(
      SELECT count(*) FROM pg_catalog.pg_index
      WHERE indrelid = pg_catalog.to_regclass(${operations})
        AND indexrelid = ANY (
          SELECT pg_catalog.to_regclass(name) FROM unnest(${names}::text[]) AS name)
        AND indisvalid AND indisready
    ) = ${names.length}`;
}

/**
 * Photos can name an object in the photo bucket in place of their bytes,
 * removing or changing a row queues its object with the bucket that holds
 * it, erasure that doesn't remove objects is refused, and the bucket can
 * be recorded.
 */
export function photoObjectColumns(sql: TransactionSql) {
  const photos = relationName(sql, "fitness_photos");
  const pending = relationName(sql, "fitness_pending_photo_deletions");
  const bucket = relationName(sql, "fitness_photo_bucket");
  const accounts = relationName(sql, "fitness_accounts");
  const clerk = relationName(sql, "fitness_pending_clerk_deletions");
  return sql`EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = pg_catalog.to_regclass(${photos})
        AND attname = 'object_key'
        AND atttypid = 'text'::regtype AND NOT attisdropped AND NOT attnotnull
    ) AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = pg_catalog.to_regclass(${photos})
        AND attname = 'bytes' AND NOT attisdropped AND NOT attnotnull
    ) AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = pg_catalog.to_regclass(${pending})
        AND attname = 'location'
        AND atttypid = 'text'::regtype AND NOT attisdropped
    ) AND pg_catalog.to_regclass(${bucket}) IS NOT NULL
      AND (
        SELECT count(*) FROM pg_catalog.pg_trigger
        WHERE tgenabled = 'O' AND (
          (tgrelid = pg_catalog.to_regclass(${photos})
            AND tgname IN ('fitness_queue_photo_object_delete', 'fitness_queue_photo_object_update'))
          OR (tgrelid IN (pg_catalog.to_regclass(${accounts}), pg_catalog.to_regclass(${clerk}))
            AND tgname = 'fitness_require_photo_cleanup')
          OR (tgrelid = pg_catalog.to_regclass(${clerk})
            AND tgname = 'fitness_keep_clerk_deletion')
        )
      ) = 5`;
}

/** The Health ledger can read and write optional session IDs. */
export function healthSessionTagColumn(sql: TransactionSql) {
  const samples = relationName(sql, "fitness_health_samples");
  return sql`EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = pg_catalog.to_regclass(${samples})
        AND attname = 'plan_session_id'
        AND atttypid = 'uuid'::regtype AND NOT attisdropped AND NOT attnotnull
    )`;
}

/** Stores a full additive plan alongside the summary earlier deployments read. */
export function proposalDetailsColumn(sql: TransactionSql) {
  const proposals = relationName(sql, "fitness_plan_proposals");
  return sql`EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = pg_catalog.to_regclass(${proposals})
        AND attname = 'plan_details'
        AND atttypid = 'jsonb'::regtype AND NOT attisdropped AND NOT attnotnull
    )`;
}
/** The Vercel deployment serving this request, when Vercel says. */
function deploymentId() {
  const id = process.env.VERCEL_DEPLOYMENT_ID;
  return id && /^dpl_[A-Za-z0-9]+$/.test(id) ? id : null;
}
/**
 * `GET /api/contract`: the highest records contract this deployment
 * understands, the minimum it serves now, the Vercel deployment that
 * answered, the identity of the database it reads (`database_id`), the
 * nonce the last raise run stored there and the schema it is configured to
 * read (FITNESS_DATABASE_SCHEMA). Only this reply reads those columns, so loads and saves keep working on a database whose
 * schema.sql predates them. Anyone can read it. It reads
 * the stored contract without a lock, so the contract raise can check it
 * while it holds the stored contract, before it commits. It answers 503
 * when the database holds no stored contract, or one newer than this
 * deployment understands, and, with the same message, when the role it
 * connects as lacks a privilege loads and saves need or a required schema
 * migration is missing.
 */
export async function handleContractStatus() {
  const headers = { "Cache-Control": "no-store" };
  try {
    // A read-only transaction in Fitness's schema, as every load and save.
    const schema = databaseSchema();
    const body = await transaction(
      async (tx) => {
        const [row] = await tx`
        SELECT contract, database_id, raise_nonce
        FROM ${relation(tx, "fitness_records_contract")}
        WHERE singleton AND contract >= ${relation(tx, "fitness_contract_floor")}()`;
        if (!row) throw new ContractUnavailable();
        const stored = statusRow.parse(row);
        const minimum = override ?? servedContract(stored.contract);
        if (!(await loadsAndSavesGranted(tx)) || !(await schemaReady(tx)))
          throw new ContractUnavailable();
        return {
          highest: highestAppContract,
          minimum,
          deployment: deploymentId(),
          database: stored.database_id,
          nonce: stored.raise_nonce,
          schema,
        };
      },
      { mode: "read only" },
    );
    return Response.json(body, { headers });
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof ContractAhead
            ? "This deployment doesn't understand the records contract Fitness stores."
            : new ContractUnavailable().message,
      },
      { status: 503, headers },
    );
  }
}
