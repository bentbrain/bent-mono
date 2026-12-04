/**
 * Compacts the receipts Fitness keeps for saves. A record save's receipt
 * keeps its status, revision and whether it removed the record. An
 * assistant request's receipt keeps its result for 30 days, then its ID
 * and fingerprint, with the undo batch while it is its connection's
 * newest. A plan proposal keeps its result. Without `--apply` it prints counts and changes nothing.
 *
 *   bun run receipts:compact            print counts
 *   bun run receipts:compact --apply    compact every account's receipts
 *
 * Each batch runs in a transaction of its own under the account's lock,
 * so the run can stop at any point and start again where it left off.
 * Saves compact the same receipts a few at a time.
 */
import { z } from "zod";
import { processPool, relation } from "../src/server/db";
import type { Pool } from "../src/server/db";
import {
  compactAccountReceipts,
  compactableReceipt,
  compactedReceipt,
} from "../src/server/store";

const batch = 200;

const counts = z.object({
  receipts: z.coerce.number(),
  compactable: z.coerce.number(),
  accounts: z.coerce.number(),
  bytes: z.coerce.number(),
  compacted_bytes: z.coerce.number(),
});

/** Counts every receipt and the ones to compact, with their result sizes. */
export async function receiptCounts(pool: Pool) {
  return counts.parse(
    (
      await pool.transaction(
        (sql) => sql`
          SELECT count(*) AS receipts,
            count(*) FILTER (WHERE ${compactableReceipt(sql)}) AS compactable,
            count(DISTINCT owner_id) FILTER (WHERE ${compactableReceipt(sql)}) AS accounts,
            coalesce(sum(pg_column_size(result)), 0) AS bytes,
            coalesce(sum(pg_column_size(CASE WHEN ${compactableReceipt(sql)}
              THEN ${compactedReceipt(sql)} ELSE receipt.result END)), 0) AS compacted_bytes
          FROM ${relation(sql, "fitness_operations")} receipt`,
        "read only",
      )
    )[0],
  );
}

/** Compacts every account's receipts in batches and returns how many. */
export async function compactAllReceipts(pool: Pool, size = batch) {
  const owners = z.array(z.object({ owner_id: z.string() })).parse(
    await pool.transaction(
      (sql) => sql`
        SELECT DISTINCT owner_id FROM ${relation(sql, "fitness_operations")} receipt
        WHERE ${compactableReceipt(sql)} ORDER BY owner_id`,
      "read only",
    ),
  );
  let compacted = 0;
  for (const { owner_id: owner } of owners) {
    for (;;) {
      const done = await compactAccountReceipts(owner, size, pool);
      compacted += done;
      if (done < size) break;
    }
  }
  return { accounts: owners.length, compacted };
}

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;
function report(label: string, value: z.infer<typeof counts>) {
  console.log(
    `${label}: ${plural(value.receipts, "receipt")} with ${plural(value.bytes, "byte")} of results. ${plural(value.compactable, "receipt")} to compact in ${plural(value.accounts, "account")}, leaving about ${plural(value.compacted_bytes, "byte")}.`,
  );
}

if (import.meta.main) {
  if (!process.env.DATABASE_URL)
    throw new Error("Set the dedicated fitness database URL.");
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--apply");
  if (unknown.length)
    throw new Error(`Unknown option ${unknown.join(" ")}. Use --apply.`);
  const pool = processPool();
  try {
    report("Now", await receiptCounts(pool));
    if (!args.includes("--apply"))
      console.log("Dry run. Run again with --apply to compact them.");
    else {
      const { compacted } = await compactAllReceipts(pool);
      console.log(`Compacted ${plural(compacted, "receipt")}.`);
      report("After", await receiptCounts(pool));
    }
  } finally {
    await pool.end();
  }
}
