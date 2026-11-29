import type { TransactionSql } from "postgres";

/**
 * The tables whose rows a records contract can change: records, the save
 * receipts that hold copies of them, and plan proposals, which name
 * exercises. Each is named for the records contract Fitness stores, so
 * code written for an earlier contract can't find it.
 */
export const fencedTables = [
  "fitness_records",
  "fitness_operations",
  "fitness_plan_proposals",
] as const;
export type FencedTable = (typeof fencedTables)[number];

/**
 * The name `table` has while Fitness stores `contract`: its own name up to
 * contract 4, then `<table>_c<contract>`.
 */
export function fencedName(table: FencedTable, contract: number) {
  if (!Number.isSafeInteger(contract) || contract < 1)
    throw new Error("A records contract is a positive whole number.");
  const name = contract >= 5 ? `${table}_c${contract}` : table;
  // Names come only from the list above and a whole number.
  if (!/^fitness_[a-z_]+(_c\d+)?$/.test(name))
    throw new Error("Unexpected table name.");
  return name;
}

/** The message every query by earlier code gets once its tables move on. */
function fencedMessage(contract: number) {
  return `Fitness has been updated to records contract ${contract}. This deployment reads an earlier one, so it can't read or save records. Release the current version of Fitness.`;
}

/**
 * Moves the fenced tables from their names for contract `from` to their
 * names for contract `to`, in the caller's transaction. It first locks all
 * of them without waiting, failing with `lockBusy` while any is in use. Indexes,
 * constraints and keys move with each table. In each old name's place it
 * leaves a tombstone: a view with the same columns whose reads fail with
 * `fencedMessage`, and whose inserts, updates and deletes fail the same
 * way. `CREATE TABLE IF NOT EXISTS` in an earlier schema.sql skips it.
 */
export async function fenceTables(
  tx: TransactionSql,
  from: number,
  to: number,
) {
  if (to <= from) throw new Error("Fencing moves tables forward only.");
  const message = fencedMessage(to);
  // Earlier code takes these tables in different orders without the lock
  // on the stored contract. Taking all of them at once, without waiting,
  // never holds one while waiting for another, so no deadlock can form;
  // while any is busy this fails with lock_not_available.
  const names = fencedTables
    .map((table) => fencedName(table, from))
    .map((name) => `"${name}"`)
    .join(", ");
  await tx.unsafe(`LOCK TABLE ${names} IN ACCESS EXCLUSIVE MODE NOWAIT`);
  for (const table of fencedTables) {
    const old = fencedName(table, from);
    const next = fencedName(table, to);
    if (old === next) continue;
    await tx`ALTER TABLE ${tx(old)} RENAME TO ${tx(next)}`;
    // Function bodies can't take parameters, so the names above, built
    // only from constants and whole numbers, and the message, quoted as a
    // literal, are written into them.
    const literal = `'${message.replaceAll("'", "''")}'`;
    await tx.unsafe(
      `CREATE FUNCTION "${old}_fence"() RETURNS SETOF "${next}" LANGUAGE plpgsql AS $fence$ BEGIN RAISE EXCEPTION ${literal}; END $fence$`,
    );
    await tx.unsafe(
      `CREATE FUNCTION "${old}_fence_write"() RETURNS trigger LANGUAGE plpgsql AS $fence$ BEGIN RAISE EXCEPTION ${literal}; END $fence$`,
    );
    await tx.unsafe(`CREATE VIEW "${old}" AS SELECT * FROM "${old}_fence"()`);
    await tx.unsafe(
      `CREATE TRIGGER "${old}_fence" INSTEAD OF INSERT OR UPDATE OR DELETE ON "${old}" FOR EACH ROW EXECUTE FUNCTION "${old}_fence_write"()`,
    );
  }
}

/**
 * Whether `error` is lock contention a later attempt can get past:
 * PostgreSQL's lock_not_available, deadlock_detected, or a statement or
 * lock timeout (query_canceled).
 */
export function lockBusy(error: unknown) {
  const code =
    error && typeof error === "object" ? Reflect.get(error, "code") : null;
  return code === "55P03" || code === "40P01" || code === "57014";
}
