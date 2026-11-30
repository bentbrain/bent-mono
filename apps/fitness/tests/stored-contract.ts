import type { TransactionSql } from "postgres";
import { database } from "../src/server/db";
import { highestAppContract } from "../src/server/contract";
import { fencedName, fencedTables } from "../src/server/fence";

/** The contract the fenced tables are named for: the highest whose names are tables. */
async function namedFor(tx: TransactionSql) {
  for (let contract = highestAppContract; contract > 4; contract--) {
    const [row] =
      await tx`SELECT relkind FROM pg_class WHERE oid = to_regclass(${fencedName("fitness_records", contract)})`;
    if (row?.relkind === "r") return contract;
  }
  return 4;
}

/** Renames the tables from their names for `from` to their names for `to`. */
async function rename(tx: TransactionSql, from: number, to: number) {
  for (const table of fencedTables) {
    const current = fencedName(table, from);
    const next = fencedName(table, to);
    if (current !== next)
      await tx`ALTER TABLE ${tx(current)} RENAME TO ${tx(next)}`;
  }
}

/**
 * Stores `contract` in the test database, in either direction, which only
 * tests do. Up to the highest contract this code understands, the tables
 * take their names for it. A newer contract is stored alone, since this
 * code refuses records before naming tables.
 */
export async function storeContractForTests(contract: number) {
  await database().begin(async (tx) => {
    const named = await namedFor(tx);
    const names = Math.max(Math.min(contract, highestAppContract), 4);
    await rename(tx, named, names);
    await tx`INSERT INTO fitness_records_contract(singleton, contract) VALUES (true, ${contract}) ON CONFLICT (singleton) DO UPDATE SET contract=EXCLUDED.contract`;
  });
}
/** Removes the stored records contract, as in a database before schema.sql. */
export async function forgetContractForTests() {
  await database()`DELETE FROM fitness_records_contract`;
}
