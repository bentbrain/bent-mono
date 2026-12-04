import type { TransactionSql } from "postgres";
import { z } from "zod";
import { PhotoUpload } from "@bent/fitness-contracts";
import type { PhotoSummary } from "@bent/fitness-contracts";
import { relation, transaction } from "./db";
import type { Pool } from "./db";
import {
  PhotosUnavailable,
  photoObjectKey,
  photoObjects,
  photosUnavailableMessage,
} from "./photo-objects";
import type { PhotoObjects } from "./photo-objects";
const photoRow = z.object({
  id: z.string(),
  name: z.string(),
  content_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
});
/**
 * Where a photo's bytes are: in its row, from before the bucket, or the
 * bucket, with the bucket the database records.
 */
const photoSource = z.object({
  bytes: z.instanceof(Uint8Array).nullable(),
  object_key: z.string().nullable(),
  bucket: z.string().nullable(),
});
const maxPhotos = 20;
/** A photo upload the store refused. The message is safe to show. */
export class PhotoRuleError extends Error {}

/** The owner's equipment photos, oldest first. */
export async function photoList(owner: string): Promise<PhotoSummary[]> {
  const rows = await transaction(
    (sql) =>
      sql`SELECT id,name,content_type FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} ORDER BY created_at`,
  );
  return rows.map((r) => {
    const row = photoRow.parse(r);
    return { id: row.id, name: row.name, type: row.content_type };
  });
}

/** Adds the owner's account if it's new and locks it for the transaction. */
async function lockAccount(sql: TransactionSql, owner: string) {
  await sql`INSERT INTO ${relation(sql, "fitness_accounts")}(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
  await sql`SELECT owner_id FROM ${relation(sql, "fitness_accounts")} WHERE owner_id=${owner} FOR UPDATE`;
}
/** Whether the photo is saved; otherwise refuses an account at the limit. */
async function alreadySaved(sql: TransactionSql, owner: string, id: string) {
  const [existing] =
    await sql`SELECT id FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND id=${id}`;
  if (existing) return true;
  const [count] =
    await sql`SELECT count(*)::integer AS total FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner}`;
  if (!count || z.number().parse(count.total) >= maxPhotos)
    throw new PhotoRuleError(
      "Keep up to 20 equipment photos. Remove a photo before adding another.",
    );
  return false;
}

/**
 * Queues `key` in `objects`' bucket for removal under a lease for one
 * upload or move, until its window ends. Only the holder of the lease can
 * name the object in a row, and cleanup leaves it alone until the window
 * ends, by which time any request writing the object has finished.
 */
async function reserveObject(
  sql: TransactionSql,
  objects: PhotoObjects,
  owner: string,
  key: string,
  lease: string,
) {
  const [row] =
    await sql`INSERT INTO ${relation(sql, "fitness_pending_photo_deletions")}(object_key, owner_id, upload_id, retry_at, location)
    VALUES(${key}, ${owner}, ${lease}, now() + interval '1 hour', ${objects.location}) RETURNING created_at`;
  // The write is authorized from this time; see `PhotoObjects.put`.
  return z.date().parse(row?.created_at);
}
/** Throws `PhotosUnavailable` unless `location` names the configured bucket. */
function requireLocation(objects: PhotoObjects, location: unknown) {
  if (location !== objects.location) {
    console.error("fitness.photos.bucket_mismatch");
    throw new PhotosUnavailable();
  }
}
/**
 * Refuses photo storage other than the bucket the database records. While
 * it records none, any bucket passes: no row names an object yet.
 */
async function checkBucket(sql: TransactionSql, objects: PhotoObjects) {
  const [row] =
    await sql`SELECT location FROM ${relation(sql, "fitness_photo_bucket")}`;
  if (row) requireLocation(objects, row.location);
}
/**
 * Records the configured bucket when the database records none, then
 * refuses any other. Called in the transaction whose row first names an
 * object stored there, so only a bucket that took a write is recorded.
 */
async function recordBucket(sql: TransactionSql, objects: PhotoObjects) {
  await sql`INSERT INTO ${relation(sql, "fitness_photo_bucket")}(location) VALUES(${objects.location}) ON CONFLICT DO NOTHING`;
  const [row] =
    await sql`SELECT location FROM ${relation(sql, "fitness_photo_bucket")}`;
  requireLocation(objects, row?.location);
}
/**
 * Locks the reservation of `key` until the transaction ends, so cleanup
 * and revocation wait for it. Throws when the lease was revoked.
 */
async function lockReservation(
  sql: TransactionSql,
  key: string,
  lease: string,
) {
  const [own] =
    await sql`SELECT object_key FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE object_key=${key} AND upload_id=${lease} FOR UPDATE`;
  if (!own) throw new Error("The photo's object reservation was revoked.");
}
/** Ends the locked reservation, in the transaction whose row names the object. */
async function endReservation(sql: TransactionSql, key: string) {
  await sql`DELETE FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE object_key=${key}`;
}
/**
 * Gives up a reservation this request still holds, leaving the object
 * queued. With `written`, the request to write the object has finished, so
 * the object is removed now; otherwise it might still land, and cleanup
 * waits for the window to end. A reservation the request no longer holds,
 * because its row committed or its lease was revoked, is left as it is.
 * Never throws: whatever stays queued, the daily cleanup removes.
 */
async function abandonReservation(
  objects: PhotoObjects,
  key: string,
  lease: string,
  written: boolean,
) {
  try {
    const [held] = await transaction(
      (sql) =>
        sql`UPDATE ${relation(sql, "fitness_pending_photo_deletions")}
          SET upload_id = NULL, retry_at = CASE WHEN ${written} THEN now() ELSE retry_at END
          WHERE object_key=${key} AND upload_id=${lease} RETURNING object_key`,
    );
    if (held && written)
      await removeQueued(
        objects,
        (sql) =>
          sql`object_key = ${key} AND upload_id IS NULL AND retry_at <= now()`,
      );
  } catch {
    // The reservation stays queued until the daily cleanup.
  }
}

/**
 * Saves a photo whose bytes match its declared type and fit in 2 MB. An ID
 * already saved is left as it is, so a retried upload saves once.
 *
 * The bytes go to a new object in the photo bucket, reserved first, before
 * the row that names them commits; see `reserveObject`. Whatever stops the
 * upload part way leaves the object queued for removal.
 */
export async function photoSave(owner: string, input: PhotoUpload) {
  const data = PhotoUpload.parse(input);
  const bytes = Buffer.from(data.base64, "base64");
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const png = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const webp =
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP";
  if (
    bytes.length > 2 * 1024 * 1024 ||
    !(data.type === "image/jpeg"
      ? jpeg
      : data.type === "image/png"
        ? png
        : webp)
  )
    throw new PhotoRuleError("Choose a JPEG, PNG or WebP photo under 2 MB.");
  const objects = photoObjects();
  if (!objects) throw new PhotosUnavailable();
  const key = photoObjectKey(owner, data.id);
  const lease = crypto.randomUUID();
  const reservedAt = await transaction(async (sql) => {
    await checkBucket(sql, objects);
    await lockAccount(sql, owner);
    if (await alreadySaved(sql, owner, data.id)) return null;
    return reserveObject(sql, objects, owner, key, lease);
  });
  if (!reservedAt) return { saved: true as const };
  try {
    await objects.put(key, bytes, data.type, reservedAt);
  } catch (error) {
    await abandonReservation(objects, key, lease, false);
    console.error("fitness.photos.write_failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    throw new PhotosUnavailable();
  }
  let saved: boolean;
  try {
    saved = await transaction(async (sql) => {
      await lockReservation(sql, key, lease);
      await lockAccount(sql, owner);
      if (await alreadySaved(sql, owner, data.id)) return false;
      await endReservation(sql, key);
      await recordBucket(sql, objects);
      await sql`INSERT INTO ${relation(sql, "fitness_photos")}(owner_id,id,name,content_type,object_key) VALUES(${owner},${data.id},${data.name},${data.type},${key})`;
      return true;
    });
  } catch (error) {
    await abandonReservation(objects, key, lease, true);
    throw error;
  }
  // Another request saved this photo while this one wrote its copy.
  if (!saved) await abandonReservation(objects, key, lease, true);
  return { saved: true as const };
}

/**
 * Claims the queued objects `which` selects in `objects`' bucket and whose
 * rows are gone, removes each from that bucket, and returns how many it
 * removed and how many failed. Objects queued in another bucket stay
 * queued. A claimed entry waits 15 minutes before cleanup claims it again,
 * and its lease is revoked. It never records the bucket, and with nothing
 * to claim it leaves storage alone.
 */
async function removeQueued(
  objects: PhotoObjects,
  which: (sql: TransactionSql) => ReturnType<TransactionSql>,
  pool?: Pool,
) {
  const keys = await transaction(
    (sql) => sql<{ object_key: string }[]>`
      WITH due AS (
        SELECT object_key FROM ${relation(sql, "fitness_pending_photo_deletions")} AS pending
        WHERE ${which(sql)}
          AND pending.location = ${objects.location}
          AND NOT EXISTS (
            SELECT 1 FROM ${relation(sql, "fitness_photos")} AS photo
            WHERE photo.object_key = pending.object_key
          )
        ORDER BY retry_at, object_key
        LIMIT 100 FOR UPDATE SKIP LOCKED
      )
      UPDATE ${relation(sql, "fitness_pending_photo_deletions")} AS pending
        SET upload_id = NULL, retry_at = now() + interval '15 minutes'
        FROM due WHERE pending.object_key = due.object_key
        RETURNING pending.object_key`,
    { pool },
  );
  const results = await Promise.allSettled(
    keys.map(async ({ object_key }) => {
      await objects.remove(object_key);
      await transaction(
        (sql) =>
          sql`DELETE FROM ${relation(sql, "fitness_pending_photo_deletions")}
            WHERE object_key=${object_key} AND upload_id IS NULL AND location=${objects.location}`,
        { pool },
      );
    }),
  );
  const failed = results.filter((result) => result.status === "rejected");
  return { removed: results.length - failed.length, failed: failed.length };
}

/**
 * Removes the owner's queued photo objects, after revoking the leases of
 * uploads still writing theirs. True once none remain; objects an upload
 * may still be writing stay queued until its window ends.
 */
export async function removeOwnerPhotoObjects(owner: string, pool?: Pool) {
  await transaction(
    (sql) =>
      sql`UPDATE ${relation(sql, "fitness_pending_photo_deletions")} SET upload_id = NULL WHERE owner_id=${owner} AND upload_id IS NOT NULL`,
    { pool },
  );
  const objects = photoObjects();
  if (objects)
    await removeQueued(
      objects,
      (sql) =>
        sql`owner_id = ${owner} AND upload_id IS NULL AND retry_at <= now()`,
      pool,
    );
  const [left] = await transaction(
    (sql) =>
      sql`SELECT 1 FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE owner_id=${owner} LIMIT 1`,
    { pool },
  );
  return left === undefined;
}

/**
 * Removes a bounded batch of queued photo objects in the configured bucket
 * whose window or retry time has passed, and reports those due in any
 * other bucket. Returns how many it removed.
 */
export async function removeDuePhotoObjects() {
  const objects = photoObjects();
  if (!objects) return 0;
  const { removed, failed } = await removeQueued(
    objects,
    (sql) => sql`retry_at <= now()`,
  );
  if (failed) console.error("fitness.photos.remove_failed", { count: failed });
  const [elsewhere] = await transaction(
    (sql) =>
      sql`SELECT count(*)::integer AS count FROM ${relation(sql, "fitness_pending_photo_deletions")}
        WHERE retry_at <= now() AND location IS DISTINCT FROM ${objects.location}`,
  );
  const count = z.number().parse(elsewhere?.count);
  if (count) console.error("fitness.photos.queued_elsewhere", { count });
  return removed;
}

/**
 * Removes the photo. A trigger queues its object in the same transaction,
 * and the object is removed once that commits; if removal fails, the daily
 * cleanup retries it.
 */
export async function photoRemove(owner: string, id: string) {
  const photo = z.uuid().parse(id);
  const [row] = await transaction(
    (sql) =>
      sql`DELETE FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND id=${photo} RETURNING object_key`,
  );
  const key = z
    .string()
    .nullable()
    .parse(row?.object_key ?? null);
  const objects = photoObjects();
  if (key && objects)
    await removeQueued(
      objects,
      (sql) =>
        sql`object_key = ${key} AND upload_id IS NULL AND retry_at <= now()`,
    ).catch(() => undefined);
  return { deleted: true as const };
}

/** Thrown inside a move when the photo was removed or moved meanwhile. */
class PhotoMoved extends Error {}

/**
 * Moves a photo saved before the photo bucket into it: copies its bytes to
 * a new reserved object, reads the copy back to check it, then names the
 * object in the row and clears the row's bytes in one transaction. Returns
 * false, leaving nothing behind, when the photo is gone, already in the
 * bucket or replaced under the same ID meanwhile, and throws when the move failed; the photo then keeps its bytes.
 */
export async function movePhotoToBucket(
  objects: PhotoObjects,
  owner: string,
  id: string,
) {
  const key = photoObjectKey(owner, id);
  const lease = crypto.randomUUID();
  // The bytes are read and the object reserved together, with the row
  // locked, so erasure either removes the row first or finds the
  // reservation afterwards.
  const reserved = await transaction(async (sql) => {
    await checkBucket(sql, objects);
    const [row] =
      await sql`SELECT content_type,bytes FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND id=${id} AND bytes IS NOT NULL FOR UPDATE`;
    if (!row) return null;
    const source = z
      .object({ content_type: z.string(), bytes: z.instanceof(Uint8Array) })
      .parse(row);
    return {
      source,
      at: await reserveObject(sql, objects, owner, key, lease),
    };
  });
  if (!reserved) return false;
  const { source } = reserved;
  try {
    await objects.put(key, source.bytes, source.content_type, reserved.at);
  } catch (error) {
    await abandonReservation(objects, key, lease, false);
    throw error;
  }
  try {
    const copy = await objects.get(key);
    if (!copy || !Buffer.from(copy).equals(Buffer.from(source.bytes)))
      throw new Error("The photo's copy in the bucket doesn't match.");
    await transaction(async (sql) => {
      await lockReservation(sql, key, lease);
      // Only the photo whose bytes were copied, not one saved since under
      // the same ID.
      const [updated] =
        await sql`UPDATE ${relation(sql, "fitness_photos")} SET object_key=${key}, bytes=NULL
          WHERE owner_id=${owner} AND id=${id}
            AND bytes=${source.bytes} AND content_type=${source.content_type}
          RETURNING id`;
      if (!updated) throw new PhotoMoved();
      await endReservation(sql, key);
      await recordBucket(sql, objects);
    });
  } catch (error) {
    await abandonReservation(objects, key, lease, true);
    if (error instanceof PhotoMoved) return false;
    throw error;
  }
  return true;
}

/**
 * A photo's bytes: from its row when it was saved before the photo bucket,
 * otherwise from the bucket. Null when the bucket holds nothing for it.
 * Throws `PhotosUnavailable` while the bucket isn't configured or isn't
 * the one the database records.
 */
async function photoBytes(source: unknown) {
  const row = photoSource.parse(source);
  if (row.bytes) return row.bytes;
  const objects = photoObjects();
  if (!objects || !row.object_key) throw new PhotosUnavailable();
  requireLocation(objects, row.bucket);
  return objects.get(row.object_key);
}

const notFound = () =>
  new Response("Photo not found.", {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });

/** A photo's bytes as a response that never renders as a document. */
export async function photoResponse(owner: string, id: string) {
  const [row] = await transaction(
    (sql) =>
      sql`SELECT content_type,bytes,object_key,
        (SELECT location FROM ${relation(sql, "fitness_photo_bucket")}) AS bucket
        FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND id=${id}`,
  );
  if (!row) return notFound();
  let bytes: Uint8Array | null;
  try {
    bytes = await photoBytes(row);
  } catch (error) {
    if (!(error instanceof PhotosUnavailable))
      console.error("fitness.photos.read_failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
    return new Response(photosUnavailableMessage, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (!bytes) return notFound();
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": photoRow.shape.content_type.parse(row.content_type),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
