import type postgres from "postgres";
import { database } from "../src/server/db";

/**
 * Runs `work` in one transaction with the contract table's forward-only
 * trigger off, so a test can lower the stored contract or change the
 * database's identity, which schema.sql refuses otherwise. `table` names
 * the contract table, qualified when it isn't on the search path.
 */
export async function rewriteContractForTests(
  sql: postgres.Sql,
  work: (tx: postgres.TransactionSql) => Promise<unknown>,
  table = "fitness_records_contract",
) {
  await sql.begin(async (tx) => {
    await tx.unsafe(
      `ALTER TABLE ${table} DISABLE TRIGGER fitness_contract_forward`,
    );
    await work(tx);
    await tx.unsafe(
      `ALTER TABLE ${table} ENABLE TRIGGER fitness_contract_forward`,
    );
  });
}
/** Stores `contract` in the test database, in either direction, which only tests do. */
export async function storeContractForTests(contract: number) {
  await rewriteContractForTests(
    database(),
    (tx) =>
      tx`INSERT INTO fitness_records_contract(singleton, contract) VALUES (true, ${contract}) ON CONFLICT (singleton) DO UPDATE SET contract=EXCLUDED.contract`,
  );
}
/** Removes the stored records contract, as in a database before schema.sql. */
export async function forgetContractForTests() {
  await database()`DELETE FROM fitness_records_contract`;
}
