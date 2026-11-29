import { z } from "zod";
import type { Sql, TransactionSql } from "postgres";
import { appContract } from "@bent/fitness-contracts";
import { mutationSchema } from "@bent/fitness-contracts/domain";
import { database } from "./db";
import { fencedName } from "./fence";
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
 * To raise the contract to 5:
 *
 * 1. Apply schema.sql and release the website that understands 5. It
 *    serves 4 until the raise, and marks each save's reply as a first
 *    save or a repeat.
 * 2. Release the iPhone build that declares 5 to TestFlight.
 * 3. Confirm testers can install that build.
 * 4. Hold every production promotion, rollback and alias change for the
 *    Fitness project, then run `bun run contract:raise 5
 *    --testflight-build <number> --production-frozen` with the production
 *    `DATABASE_URL`. It says when the freeze can end.
 *
 * The raise renames the tables whose rows a newer contract changes, as
 * src/server/fence.ts describes, and leaves tombstones under the earlier
 * names. Deployments from before it then fail every load and save with
 * "Fitness has been updated…", so release forward rather than rolling
 * back to one. A promotion or rollback during the raise is not allowed:
 * a deployment whose code doesn't support the stored contract fails on
 * the tombstones, with nothing lost, while deployments that support it,
 * including step 1's, keep serving. The raise samples production's
 * `/api/contract` before it locks, after the TestFlight check and as the
 * last step before it commits, and rolls back when a sample shows a
 * deployment that doesn't support the target. A switch between
 * deployments that support it passes those samples harmlessly; a switch
 * just before the commit, or a switch and its reversal between samples,
 * goes unseen. Every run ends with one sample of production, which says
 * whether the freeze can end, production needs a release forward, or what
 * it serves is unknown. Each transaction here names the tables for the
 * contract it reads.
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
 * so a raise waits for every load and save that read the value before it,
 * and none of them sees a raise part way through. The tables are named for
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
 * the shared lock. A raise during it makes its later queries fail, since
 * the tables it names then hold tombstones.
 */
export function storedContractReadOnly(sql: TransactionSql) {
  return readStored(sql, false);
}
/**
 * The oldest records contract Fitness serves now. In a transaction it is
 * read as `storedContract` reads it. Outside one it is a plain read that
 * takes no lock, so it answers at once while a raise holds the stored
 * contract, with the value from before the raise until it commits. Callers
 * outside a transaction use it only to answer early: every load and save
 * reads the stored contract again under its lock.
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
/** Those pages also sent the change by itself. */
export const pageSave = z.union([
  mutationSchema.transform((request) => ({ request, contract: undefined })),
  z.object({ request: mutationSchema, contract }).strict(),
]);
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
/** The Vercel deployment serving this request, when Vercel says. */
function deploymentId() {
  const id = process.env.VERCEL_DEPLOYMENT_ID;
  return id && /^dpl_[A-Za-z0-9]+$/.test(id) ? id : null;
}
/**
 * `GET /api/contract`: the highest records contract this deployment
 * understands, the minimum it serves now and the Vercel deployment that
 * answered. Anyone can read it. It reads the stored contract without a
 * lock, so the contract raise can check it while it holds the stored
 * contract, before it commits. It answers 503 when the database holds no
 * stored contract, or one newer than this deployment understands.
 */
export async function handleContractStatus() {
  const headers = { "Cache-Control": "no-store" };
  try {
    return Response.json(
      {
        highest: highestAppContract,
        minimum: await minimumAppContract(),
        deployment: deploymentId(),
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
