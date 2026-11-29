import { database } from "../src/server/db";
/**
 * Sets the records contract the test database stores, in either direction,
 * which only tests do.
 */
export async function storeContractForTests(contract: number) {
  await database()`UPDATE fitness_records_contract SET contract=${contract} WHERE singleton`;
}
