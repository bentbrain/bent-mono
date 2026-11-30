/**
 * The tables whose rows a records contract can change: records, the save
 * receipts that hold copies of them, and plan proposals, which name
 * exercises. Each is named for the records contract Fitness stores.
 */
export const fencedTables = [
  "fitness_records",
  "fitness_operations",
  "fitness_plan_proposals",
] as const;
type FencedTable = (typeof fencedTables)[number];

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
