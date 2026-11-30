import { z } from "zod";
import type { Sql, TransactionSql } from "postgres";
import { appContract } from "@bent/fitness-contracts";
import { mutationSchema } from "@bent/fitness-contracts/domain";
import { database } from "./db";
import { fencedName, fencedTables } from "./fence";
import { pageOutdatedMessage } from "../page-outdated";
/**
 * The oldest records contract (`X-Fitness-Contract`) Fitness serves. It is
 * held in the database (`fitness_records_contract`), so every deployment
 * that shares it serves the same records. Fitness stores contract 4.
 * Saves that need a newer contract than the stored one are refused, so
 * every stored record stays readable by the builds Fitness serves. It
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
 * Each transaction here names the tables for the contract it reads, as
 * src/server/fence.ts describes, so a deployment of this code serves
 * contract 4 and reads and saves records correctly at contract 5.
 */
/** The highest records contract this deployment understands. */
export const highestAppContract = appContract;
/**
 * The lowest minimum this deployment serves. Its pages and every app build
 * it serves read at least this contract.
 */
const lowestAppContract = 4;
let override: number | undefined;
/** Thrown inside a load or save for a reader older than the minimum contract. */
export class ReaderOutdated extends Error {}
/**
 * Thrown inside a load or save when Fitness stores a newer records
 * contract than this deployment understands. Its records may use fields
 * this deployment would drop, so pages reload, iPhone builds update and
 * assistants try again once a newer deployment serves them.
 */
export class ContractAhead extends ReaderOutdated {
  constructor() {
    super("Fitness is being updated. Try again shortly.");
  }
}
/** Thrown when the database holds no records contract, before schema.sql. */
export class ContractUnavailable extends Error {
  constructor() {
    super("Fitness can't read its records contract. Try again shortly.");
  }
}
/**
 * The minimum this deployment serves for a stored contract: at least the
 * lowest it handles. Refuses a stored contract newer than it understands.
 */
export function servedContract(stored: number) {
  if (stored > highestAppContract) throw new ContractAhead();
  return Math.max(lowestAppContract, stored);
}
const storedRow = z.object({ contract: z.number().int().positive() });
/** The stored records contract, the minimum served and the tables' names. */
export type Stored = {
  stored: number;
  minimum: number;
  tables: Record<"records" | "operations" | "proposals", string>;
};
const readInTransaction = new WeakMap<TransactionSql, Promise<Stored>>();
async function readStored(
  sql: Sql | TransactionSql,
  lock = true,
): Promise<Stored> {
  const [row] = lock
    ? await sql`SELECT contract FROM fitness_records_contract WHERE singleton FOR SHARE`
    : await sql`SELECT contract FROM fitness_records_contract WHERE singleton`;
  if (!row) throw new ContractUnavailable();
  const stored = storedRow.parse(row).contract;
  const served = servedContract(stored);
  return {
    stored,
    minimum: override ?? served,
    tables: {
      records: fencedName("fitness_records", stored),
      operations: fencedName("fitness_operations", stored),
      proposals: fencedName("fitness_plan_proposals", stored),
    },
  };
}
/**
 * The stored records contract, read once per transaction. In a transaction
 * it holds a shared lock on the stored value until the transaction ends,
 * so a change to it waits for every load and save that read the value
 * before it, and none of them sees one part way through. The tables are named for
 * the stored contract, so queries use `tables` through identifiers. Refuses
 * when the database holds no contract, or a newer one than this deployment
 * understands.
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
 * the shared lock.
 */
export function storedContractReadOnly(sql: TransactionSql) {
  return readStored(sql, false);
}
/**
 * The oldest records contract Fitness serves now. In a transaction it is
 * read as `storedContract` reads it. Outside one it is a plain read that
 * takes no lock, so it answers at once while a transaction holds the
 * stored contract. Callers outside a transaction use it only to answer
 * early: every load and save reads the stored contract again under its
 * lock.
 */
export async function minimumAppContract(
  sql: Sql | TransactionSql = database(),
) {
  const stored =
    "savepoint" in sql
      ? await storedContract(sql)
      : await readStored(sql, false);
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
    })
    .strict(),
  z
    .object({
      id: z.uuid(),
      decision: z.literal("dismissed"),
      contract: contract.optional(),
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
});
/**
 * Whether the role Fitness connects as has every privilege loads and saves
 * need while Fitness stores `contract`, checked without taking a lock:
 * reading the stored contract `FOR SHARE`, which needs UPDATE, locking the
 * account `FOR UPDATE` after adding it, and reading and writing the
 * records, receipts and plan proposals under their names for `contract`.
 */
async function loadsAndSavesGranted(contract: number) {
  const needed: [string, string[]][] = [
    ["fitness_records_contract", ["SELECT", "UPDATE"]],
    ["fitness_accounts", ["SELECT", "INSERT", "UPDATE"]],
    ["fitness_account_deletions", ["SELECT"]],
    ["fitness_pending_clerk_deletions", ["SELECT"]],
    ...fencedTables.map((table): [string, string[]] => [
      fencedName(table, contract),
      ["SELECT", "INSERT", "UPDATE", "DELETE"],
    ]),
  ];
  const tables = needed.flatMap(([table, privileges]) =>
    privileges.map(() => table),
  );
  const privileges = needed.flatMap(([, privileges]) => privileges);
  const [row] = await database()`
    SELECT bool_and(has_table_privilege(current_user, t.name, t.privilege)) AS granted
    FROM unnest(${tables}::text[], ${privileges}::text[]) AS t(name, privilege)`;
  return row?.granted === true;
}
/** The Vercel deployment serving this request, when Vercel says. */
function deploymentId() {
  const id = process.env.VERCEL_DEPLOYMENT_ID;
  return id && /^dpl_[A-Za-z0-9]+$/.test(id) ? id : null;
}
/**
 * `GET /api/contract`: the highest records contract this deployment
 * understands, the minimum it serves now, the Vercel deployment that
 * answered and the identity of the database it reads, `database_id`.
 * Only this reply reads that column, so loads and saves keep working on
 * a database whose schema.sql predates it. Anyone can read it. It reads
 * the stored contract without a lock, so it answers while a transaction
 * holds it. It answers 503 when the database holds no stored contract, or
 * one newer than this deployment understands, and, with the same message,
 * when the role it connects as lacks a privilege loads and saves need.
 */
export async function handleContractStatus() {
  const headers = { "Cache-Control": "no-store" };
  try {
    // One plain read, without a lock, of the contract and the identity.
    const [row] =
      await database()`SELECT contract, database_id FROM fitness_records_contract WHERE singleton`;
    if (!row) throw new ContractUnavailable();
    const stored = statusRow.parse(row);
    const minimum = override ?? servedContract(stored.contract);
    if (!(await loadsAndSavesGranted(stored.contract)))
      throw new ContractUnavailable();
    return Response.json(
      {
        highest: highestAppContract,
        minimum,
        deployment: deploymentId(),
        database: stored.database_id,
      },
      { headers },
    );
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
