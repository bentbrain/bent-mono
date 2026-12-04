import type { TransactionSql } from "postgres";
import { z } from "zod";
import { PhotoUpload } from "@bent/fitness-contracts";
import type { PhotoSummary } from "@bent/fitness-contracts";
import { relation, transaction } from "./db";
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
/** Where a photo's bytes are: in its row, from before the bucket, or the bucket. */
const photoSource = z.object({
  bytes: z.instanceof(Uint8Array).nullable(),
  object_key: z.string().nullable(),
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
 * Saves a photo whose bytes match its declared type and fit in 2 MB. An ID
 * already saved is left as it is, so a retried upload saves once.
 *
 * The bytes go to the photo bucket before the row that names them commits.
 * The object's key is queued for removal first, with this upload's ID; the
 * row and the removal of that queue entry commit together, and only while
 * the entry still carries this upload's ID. An upload that stops part way
 * leaves the entry, and cleanup removes the object.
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
  const upload = crypto.randomUUID();
  const claimed = await transaction(async (sql) => {
    await lockAccount(sql, owner);
    if (await alreadySaved(sql, owner, data.id)) return false;
    await sql`INSERT INTO ${relation(sql, "fitness_pending_photo_deletions")}(object_key, owner_id, upload_id, retry_at)
      VALUES(${key}, ${owner}, ${upload}, now() + interval '1 hour')`;
    return true;
  });
  if (!claimed) return { saved: true as const };
  let stored = false;
  try {
    await objects.put(key, bytes, data.type);
    stored = await transaction(async (sql) => {
      await lockAccount(sql, owner);
      if (await alreadySaved(sql, owner, data.id)) return false;
      const [own] =
        await sql`DELETE FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE object_key=${key} AND upload_id=${upload} RETURNING object_key`;
      // Cleanup took the object while this upload wrote it.
      if (!own) throw new Error("The photo upload's object was reclaimed.");
      await sql`INSERT INTO ${relation(sql, "fitness_photos")}(owner_id,id,name,content_type,object_key) VALUES(${owner},${data.id},${data.name},${data.type},${key})`;
      return true;
    });
  } finally {
    if (!stored) await discardObject(objects, owner, key);
  }
  return { saved: true as const };
}

/**
 * Removes an upload's object unless a row names it, as one does when the
 * row's commit succeeded but its reply was lost, then its queue entry.
 * When removal fails, the entry stays, or is queued again, for the daily
 * cleanup.
 */
async function discardObject(
  objects: PhotoObjects,
  owner: string,
  key: string,
) {
  try {
    const [named] = await transaction(
      (sql) =>
        sql`SELECT 1 FROM ${relation(sql, "fitness_photos")} WHERE object_key=${key}`,
    );
    if (!named) await objects.remove(key);
    await transaction(
      (sql) =>
        sql`DELETE FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE object_key=${key}`,
    );
  } catch (error) {
    console.error("fitness.photos.discard_failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    await transaction(
      (sql) =>
        sql`INSERT INTO ${relation(sql, "fitness_pending_photo_deletions")}(object_key, owner_id) VALUES(${key}, ${owner})
          ON CONFLICT (object_key) DO UPDATE SET upload_id = NULL, retry_at = now()`,
    ).catch(() => undefined);
  }
}

/**
 * Removes queued objects, each claimed first so a concurrent upload can no
 * longer save a row naming it, and returns how many it removed. An object
 * a photo row names is never removed; its entry is dropped. Failures stay
 * queued for 15 minutes before the next attempt.
 */
async function removeQueued(
  claim: (sql: TransactionSql) => Promise<readonly { object_key: string }[]>,
) {
  const objects = photoObjects();
  if (!objects) return 0;
  const keys = await transaction(async (sql) => {
    await sql`DELETE FROM ${relation(sql, "fitness_pending_photo_deletions")} AS pending
      USING ${relation(sql, "fitness_photos")} AS photo WHERE photo.object_key = pending.object_key`;
    return claim(sql);
  });
  const results = await Promise.allSettled(
    keys.map(async ({ object_key }) => {
      await objects.remove(object_key);
      await transaction(
        (sql) =>
          sql`DELETE FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE object_key=${object_key} AND upload_id IS NULL`,
      );
    }),
  );
  const failed = results.filter((result) => result.status === "rejected");
  if (failed[0]?.status === "rejected")
    console.error("fitness.photos.remove_failed", {
      count: failed.length,
      name:
        failed[0].reason instanceof Error
          ? failed[0].reason.name
          : typeof failed[0].reason,
    });
  return results.length - failed.length;
}

/** Removes the owner's queued photo objects. True once none remain. */
export async function removeOwnerPhotoObjects(owner: string) {
  await removeQueued(
    (sql) => sql<{ object_key: string }[]>`
      UPDATE ${relation(sql, "fitness_pending_photo_deletions")}
        SET upload_id = NULL, retry_at = now() + interval '15 minutes'
        WHERE owner_id = ${owner}
        RETURNING object_key`,
  );
  return !(await ownerHasQueuedPhotoObjects(owner));
}

/** Whether objects of the owner's photos still wait for removal. */
async function ownerHasQueuedPhotoObjects(owner: string) {
  const [row] = await transaction(
    (sql) =>
      sql`SELECT 1 FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE owner_id=${owner} LIMIT 1`,
  );
  return row !== undefined;
}

/** Removes a bounded batch of queued photo objects whose retry time passed. */
export function removeDuePhotoObjects() {
  return removeQueued(
    (sql) => sql<{ object_key: string }[]>`
      WITH due AS (
        SELECT object_key FROM ${relation(sql, "fitness_pending_photo_deletions")}
        WHERE retry_at <= now()
        ORDER BY retry_at, object_key
        LIMIT 100 FOR UPDATE SKIP LOCKED
      )
      UPDATE ${relation(sql, "fitness_pending_photo_deletions")} AS pending
        SET upload_id = NULL, retry_at = now() + interval '15 minutes'
        FROM due WHERE pending.object_key = due.object_key
        RETURNING pending.object_key`,
  );
}

/**
 * Removes the photo. Its object is queued for removal in the same
 * transaction and removed once that commits; if removal fails, the daily
 * cleanup retries it.
 */
export async function photoRemove(owner: string, id: string) {
  const photo = z.uuid().parse(id);
  const key = await transaction(async (sql) => {
    const [row] =
      await sql`DELETE FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND id=${photo} RETURNING object_key`;
    const objectKey = z
      .string()
      .nullable()
      .parse(row?.object_key ?? null);
    if (objectKey)
      await sql`INSERT INTO ${relation(sql, "fitness_pending_photo_deletions")}(object_key, owner_id) VALUES(${objectKey}, ${owner})
        ON CONFLICT (object_key) DO UPDATE SET upload_id = NULL, retry_at = now()`;
    return objectKey;
  });
  if (key)
    await removeQueued(
      (sql) => sql<{ object_key: string }[]>`
        UPDATE ${relation(sql, "fitness_pending_photo_deletions")}
          SET upload_id = NULL, retry_at = now() + interval '15 minutes'
          WHERE object_key = ${key}
          RETURNING object_key`,
    );
  return { deleted: true as const };
}

/** Thrown inside a move when the photo was removed or moved meanwhile. */
class PhotoMoved extends Error {}

/**
 * Moves a photo saved before the photo bucket into it: copies its bytes to
 * a new object, reads the copy back to check it, then names the object in
 * the row and clears the row's bytes in one transaction. The object is
 * queued for removal until then, as an upload's is. Returns false, leaving
 * nothing behind, when the photo is gone or already in the bucket.
 */
export async function movePhotoToBucket(
  objects: PhotoObjects,
  owner: string,
  id: string,
) {
  const [row] = await transaction(
    (sql) =>
      sql`SELECT content_type,bytes FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND id=${id} AND bytes IS NOT NULL`,
  );
  if (!row) return false;
  const source = z
    .object({ content_type: z.string(), bytes: z.instanceof(Uint8Array) })
    .parse(row);
  const key = photoObjectKey(owner, id);
  const upload = crypto.randomUUID();
  await transaction(
    (sql) =>
      sql`INSERT INTO ${relation(sql, "fitness_pending_photo_deletions")}(object_key, owner_id, upload_id, retry_at)
        VALUES(${key}, ${owner}, ${upload}, now() + interval '1 hour')`,
  );
  let moved = false;
  try {
    await objects.put(key, source.bytes, source.content_type);
    const copy = await objects.get(key);
    if (!copy || !Buffer.from(copy).equals(Buffer.from(source.bytes)))
      throw new Error("The photo's copy in the bucket doesn't match.");
    await transaction(async (sql) => {
      const [own] =
        await sql`DELETE FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE object_key=${key} AND upload_id=${upload} RETURNING object_key`;
      if (!own) throw new Error("The photo's object was reclaimed.");
      const [updated] =
        await sql`UPDATE ${relation(sql, "fitness_photos")} SET object_key=${key}, bytes=NULL WHERE owner_id=${owner} AND id=${id} AND bytes IS NOT NULL RETURNING id`;
      if (!updated) throw new PhotoMoved();
    });
    moved = true;
  } catch (error) {
    if (!(error instanceof PhotoMoved)) throw error;
  } finally {
    if (!moved) await discardObject(objects, owner, key);
  }
  return moved;
}

/**
 * A photo's bytes: from its row when it was saved before the photo bucket,
 * otherwise from the bucket. Null when the bucket holds nothing for it.
 * Throws `PhotosUnavailable` while the bucket isn't configured.
 */
export async function photoBytes(source: unknown) {
  const row = photoSource.parse(source);
  if (row.bytes) return row.bytes;
  const objects = photoObjects();
  if (!objects || !row.object_key) throw new PhotosUnavailable();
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
      sql`SELECT content_type,bytes,object_key FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner} AND id=${id}`,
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
