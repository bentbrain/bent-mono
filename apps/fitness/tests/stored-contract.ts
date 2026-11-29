import { database } from "../src/server/db";
/**
 * Sets the records contract the test database stores, in either direction,
 * which only tests do.
 */
export async function storeContractForTests(contract: number) {
  await database()`INSERT INTO fitness_records_contract(singleton, contract) VALUES (true, ${contract}) ON CONFLICT (singleton) DO UPDATE SET contract=EXCLUDED.contract`;
}
/** Removes the stored records contract, as in a database before schema.sql. */
export async function forgetContractForTests() {
  await database()`DELETE FROM fitness_records_contract`;
}
