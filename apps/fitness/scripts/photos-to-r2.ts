/**
 * Moves equipment photos saved in Postgres into the photo bucket, one at a
 * time: each photo's bytes are copied to the bucket and checked, then the
 * row names the object and its bytes are cleared. Without `--apply` it
 * only counts. Running it again carries on with the photos still in
 * Postgres. It prints counts only, and exits 1 when a photo failed to move.
 *
 *   bun run photos:move           # counts what would move
 *   bun run photos:move --apply   # moves them
 */
import { z } from "zod";
import { processPool, relation, transaction } from "../src/server/db";
import { photoObjects } from "../src/server/photo-objects";
import { movePhotoToBucket } from "../src/server/photo-store";

/** A refusal whose message is safe to print. */
class MoveRefused extends Error {}
const counts = z.object({ in_postgres: z.number(), in_bucket: z.number() });
const candidate = z.object({ owner_id: z.string(), id: z.string() });

/** How many photos keep their bytes in Postgres and how many are in the bucket. */
async function count() {
  const [row] = await transaction(
    (sql) =>
      sql`SELECT count(*) FILTER (WHERE bytes IS NOT NULL)::integer AS in_postgres,
        count(*) FILTER (WHERE object_key IS NOT NULL)::integer AS in_bucket
        FROM ${relation(sql, "fitness_photos")}`,
    { mode: "read only" },
  );
  return counts.parse(row);
}

/**
 * Moves every photo still in Postgres, in batches, skipping any that
 * failed earlier in this run. Returns how many moved and failed.
 */
export async function movePhotos() {
  const objects = photoObjects();
  if (!objects)
    throw new MoveRefused(
      "Set FITNESS_R2_ACCOUNT_ID, FITNESS_R2_ACCESS_KEY_ID, FITNESS_R2_SECRET_ACCESS_KEY and FITNESS_PHOTOS_BUCKET.",
    );
  const failed = new Set<string>();
  let moved = 0;
  for (;;) {
    const skipped = [...failed];
    const batch = z.array(candidate).parse(
      await transaction(
        (sql) =>
          sql`SELECT owner_id, id::text AS id FROM ${relation(sql, "fitness_photos")}
            WHERE bytes IS NOT NULL AND NOT (owner_id || ' ' || id::text = ANY(${skipped}::text[]))
            ORDER BY created_at, owner_id, id LIMIT 25`,
        { mode: "read only" },
      ),
    );
    if (!batch.length) break;
    for (const photo of batch) {
      try {
        if (await movePhotoToBucket(objects, photo.owner_id, photo.id)) moved++;
      } catch {
        failed.add(`${photo.owner_id} ${photo.id}`);
      }
    }
  }
  return { moved, failed: failed.size };
}

/** Prints the counts, and with `apply`, moves the photos first. */
async function run(apply: boolean) {
  const before = await count();
  console.log(`Photos in Postgres: ${before.in_postgres}`);
  console.log(`Photos in the bucket: ${before.in_bucket}`);
  if (!apply) return;
  const result = await movePhotos();
  const after = await count();
  console.log(`Moved: ${result.moved}`);
  console.log(`Failed: ${result.failed}`);
  console.log(`Photos left in Postgres: ${after.in_postgres}`);
  if (result.failed) process.exitCode = 1;
}

if (import.meta.main) {
  if (!process.env.DATABASE_URL)
    throw new Error("Set the dedicated fitness database URL.");
  const apply = process.argv.slice(2).includes("--apply");
  // The pool is made inside the handler: an error parsing the URL would
  // otherwise print it, password included.
  let pool: ReturnType<typeof processPool> | undefined;
  try {
    pool = processPool();
    await run(apply);
  } catch (error) {
    // Only this script's own messages are printed, never a driver's.
    console.log(
      error instanceof MoveRefused
        ? error.message
        : "The move stopped: Fitness couldn't reach the database or photo storage.",
    );
    process.exitCode = 1;
  } finally {
    await pool?.end().catch(() => undefined);
  }
}
