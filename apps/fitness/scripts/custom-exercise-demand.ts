/**
 * Prints the movements accepted plans add most often to guide catalogue
 * additions. Pass how many to print, 25 by default.
 *
 *   bun run demand:custom-exercises 50
 */
import { z } from "zod";
import { processPool, relation } from "../src/server/db";

if (!process.env.DATABASE_URL)
  throw new Error("Set the dedicated fitness database URL.");
const limit = z.coerce
  .number()
  .int()
  .min(1)
  .max(1000)
  .parse(process.argv[2] ?? 25);
const row = z.object({
  movement: z.string(),
  equipment: z.string(),
  load: z.string(),
  pattern: z.string(),
  requests: z.number(),
  first_requested: z.coerce.date(),
  last_requested: z.coerce.date(),
});
const day = (date: Date) => date.toISOString().slice(0, 10);
const pool = processPool();
try {
  const rows = z
    .array(row)
    .parse(
      await pool.transaction(
        (sql) =>
          sql`SELECT name AS movement, equipment, load, pattern, requests, first_requested, last_requested FROM ${relation(sql, "fitness_custom_exercise_demand")} ORDER BY requests DESC, last_requested DESC, movement LIMIT ${limit}`,
        "read only",
      ),
    );
  if (!rows.length) console.log("No custom exercises recorded yet.");
  else
    console.table(
      rows.map((r) => ({
        movement: r.movement,
        equipment: r.movement === "other" ? "" : r.equipment || "none",
        load: r.load,
        pattern: r.pattern,
        requests: r.requests,
        first: day(r.first_requested),
        latest: day(r.last_requested),
      })),
    );
} finally {
  await pool.end();
}
