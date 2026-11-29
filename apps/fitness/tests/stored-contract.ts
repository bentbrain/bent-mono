import type { TransactionSql } from "postgres";
import { database } from "../src/server/db";
import { highestAppContract } from "../src/server/contract";
import { fenceTables, fencedName, fencedTables } from "../src/server/fence";

/** The contract the fenced tables are named for: the highest whose names are tables. */
async function namedFor(tx: TransactionSql) {
  for (let contract = highestAppContract; contract > 4; contract--) {
    const [row] =
      await tx`SELECT relkind FROM pg_class WHERE oid = to_regclass(${fencedName("fitness_records", contract)})`;
    if (row?.relkind === "r") return contract;
  }
  return 4;
}

/** Moves the fenced tables back to their names for `to`, which only tests do. */
async function unfence(tx: TransactionSql, from: number, to: number) {
  for (const table of fencedTables) {
    const current = fencedName(table, from);
    const earlier = fencedName(table, to);
    if (current === earlier) continue;
    await tx`DROP VIEW ${tx(earlier)}`;
    await tx`DROP FUNCTION ${tx(`${earlier}_fence`)}()`;
    await tx`DROP FUNCTION ${tx(`${earlier}_fence_write`)}()`;
    await tx`ALTER TABLE ${tx(current)} RENAME TO ${tx(earlier)}`;
  }
}

/**
 * Stores `contract` in the test database, in either direction, which only
 * tests do. Up to the highest contract this code understands, the fenced
 * tables move to the names for it, as a raise moves them. A newer contract
 * is stored alone, since this code refuses records before naming tables.
 */
export async function storeContractForTests(contract: number) {
  await database().begin(async (tx) => {
    const named = await namedFor(tx);
    const target = Math.min(contract, highestAppContract);
    const names = Math.max(target, 4);
    if (names > named) await fenceTables(tx, named, names);
    if (names < named) await unfence(tx, named, names);
    await tx`INSERT INTO fitness_records_contract(singleton, contract) VALUES (true, ${contract}) ON CONFLICT (singleton) DO UPDATE SET contract=EXCLUDED.contract`;
  });
}
/** Removes the stored records contract, as in a database before schema.sql. */
export async function forgetContractForTests() {
  await database()`DELETE FROM fitness_records_contract`;
}
