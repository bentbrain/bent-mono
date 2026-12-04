import { createHash, timingSafeEqual } from "node:crypto";
import { auth, clerkClient } from "@clerk/tanstack-react-start/server";
import { reverificationError } from "@clerk/shared/authorization-errors";
import { clerkNotFound } from "./auth";
import { storedContract } from "./contract";
import { relation, transaction } from "./db";
import { ContractUnavailable, ReaderOutdated } from "./contract-errors";
import { removeDuePhotoObjects, removeOwnerPhotoObjects } from "./photo-store";

/** What the deletion page shows when a newer Fitness release stores the records. */
const deletionOutdatedMessage =
  "Fitness has been updated. Reload this page, then delete your account again.";

async function eraseFitnessData(owner: string, state?: string) {
  await transaction(async (sql) => {
    await sql`SET LOCAL lock_timeout = '5s'`;
    await sql`SET LOCAL statement_timeout = '15s'`;
    // The account INSERT trigger takes the same lock, so a write either
    // finishes before erasure or sees the digest and cannot recreate data.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${owner}, 171141942))`;
    // This erasure removes the account's photo objects once it commits.
    await sql`SELECT set_config('fitness.photo_objects', 'removed', true)`;
    await sql`INSERT INTO ${relation(sql, "fitness_account_deletions")}(owner_digest) VALUES(sha256(convert_to(${owner}, 'UTF8'))) ON CONFLICT DO NOTHING`;
    await sql`DELETE FROM ${relation(sql, "fitness_illustration_reports")} WHERE owner_id=${owner}`;
    await sql`DELETE FROM ${relation(sql, "fitness_device_sequences")} WHERE owner_id=${owner}`;
    await sql`DELETE FROM ${relation(sql, "fitness_device_enrollments")} WHERE owner_id=${owner}`;
    await sql`DELETE FROM ${relation(sql, "fitness_device_issuance_leases")} WHERE owner_id=${owner}`;
    await sql`DELETE FROM ${relation(sql, "fitness_health_samples")} WHERE owner_id=${owner}`;
    // A trigger queues each removed row's object in the photo bucket; they
    // are removed once erasure commits, and the daily retry removes any left.
    await sql`DELETE FROM ${relation(sql, "fitness_photos")} WHERE owner_id=${owner}`;
    // Read under a shared lock, so a raise waits for erasure to finish, and
    // erasure refuses a stored contract newer than this code understands.
    await storedContract(sql);
    await sql`DELETE FROM ${relation(sql, "fitness_records")} WHERE owner_id=${owner}`;
    await sql`DELETE FROM ${relation(sql, "fitness_operations")} WHERE owner_id=${owner}`;
    await sql`DELETE FROM ${relation(sql, "fitness_plan_proposals")} WHERE owner_id=${owner}`;
    await sql`DELETE FROM ${relation(sql, "fitness_accounts")} WHERE owner_id=${owner}`;
    await sql`INSERT INTO ${relation(sql, "fitness_pending_clerk_deletions")}(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
    if (state) {
      await sql`INSERT INTO ${relation(sql, "fitness_account_deletion_receipts")}(state_digest, owner_digest)
        VALUES(sha256(convert_to(${state}, 'UTF8')), sha256(convert_to(${owner}, 'UTF8')))
        ON CONFLICT DO NOTHING`;
    }
  });
}

/** Deletes the reverified browser account the person explicitly confirmed. */
export async function deleteFitnessAccount(owner: string, state?: string) {
  const { userId, has, actor } = await auth();
  if (!userId || userId !== owner || actor)
    return { error: "Sign in as the Fitness account you want to delete." };
  if (!has?.({ reverification: "strict" }))
    return reverificationError("strict");

  try {
    await eraseFitnessData(userId, state);
  } catch (error) {
    // Nothing was erased: this deployment is older than the records
    // Fitness stores, or the database holds no contract.
    if (error instanceof ReaderOutdated)
      return { error: deletionOutdatedMessage };
    if (error instanceof ContractUnavailable) return { error: error.message };
    console.error("fitness.account.erase_failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    return {
      error: "Fitness could not confirm that your data was deleted. Try again.",
    };
  }

  // Deletion is complete once the photo objects and the Clerk sign-in are
  // gone. Whatever remains is retried daily.
  const photosRemoved = await removeOwnerPhotoObjects(userId).catch(
    () => false,
  );
  const deleted = await finishClerkDeletion(userId).catch(() => false);
  return deleted && photosRemoved ? { deleted: true } : { pending: true };
}

export async function hasPendingDeletion(owner: string) {
  const [row] = await transaction(
    (sql) =>
      sql`SELECT 1 FROM ${relation(sql, "fitness_pending_clerk_deletions")} WHERE owner_id=${owner}`,
  );
  return row !== undefined;
}

/** Called after a reload, even when Clerk has already removed the session. */
export async function recoverDeletion(owner: string, state: string) {
  const [receipt] = await transaction(
    (sql) => sql`SELECT EXISTS(
        SELECT 1 FROM ${relation(sql, "fitness_pending_clerk_deletions")} WHERE owner_id=${owner}
      ) OR EXISTS(
        SELECT 1 FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE owner_id=${owner}
      ) AS pending
      FROM ${relation(sql, "fitness_account_deletion_receipts")}
      WHERE state_digest=sha256(convert_to(${state}, 'UTF8'))
        AND owner_digest=sha256(convert_to(${owner}, 'UTF8'))
        AND expires_at > now()`,
  );
  return receipt ? { complete: receipt.pending === false } : null;
}

async function finishClerkDeletion(owner: string) {
  try {
    await clerkClient().users.deleteUser(owner);
  } catch (error) {
    if (!clerkNotFound(error)) {
      console.error("fitness.account.clerk_delete_failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }
  // The request stays pending, and earlier releases keep reporting it
  // pending, until the account's photo objects are gone too.
  const [row] = await transaction(
    (sql) => sql`
      WITH finished AS (
        DELETE FROM ${relation(sql, "fitness_pending_clerk_deletions")}
        WHERE owner_id=${owner} AND NOT EXISTS (
          SELECT 1 FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE owner_id=${owner}
        )
        RETURNING owner_id
      )
      SELECT NOT EXISTS (
        SELECT 1 FROM ${relation(sql, "fitness_pending_photo_deletions")} WHERE owner_id=${owner}
      ) AS done`,
  );
  return row?.done === true;
}

/**
 * Claims a bounded batch of Clerk deletions and removes a bounded batch of
 * queued photo objects. Expired claims can run again if a worker stops.
 * Returns how many Clerk deletions finished.
 */
async function retryPendingDeletions() {
  await removeDuePhotoObjects().catch((error: unknown) => {
    console.error("fitness.photos.cleanup_failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
  });
  await transaction(
    (sql) =>
      sql`DELETE FROM ${relation(sql, "fitness_account_deletion_receipts")} WHERE expires_at <= now()`,
  );
  const batch = await transaction(
    (sql) => sql<{ owner_id: string }[]>`
      WITH due AS (
        SELECT owner_id FROM ${relation(sql, "fitness_pending_clerk_deletions")}
        WHERE retry_at <= now()
        ORDER BY retry_at, owner_id
        LIMIT 10 FOR UPDATE SKIP LOCKED
      )
      UPDATE ${relation(sql, "fitness_pending_clerk_deletions")} AS pending
        SET retry_at = now() + interval '15 minutes'
        FROM due WHERE pending.owner_id = due.owner_id
        RETURNING pending.owner_id`,
  );
  const results = await Promise.allSettled(
    batch.map(({ owner_id }) => finishClerkDeletion(owner_id)),
  );
  return results.filter(
    (result) => result.status === "fulfilled" && result.value,
  ).length;
}

export async function handleDeletionCron(request: Request) {
  const secret = process.env.CRON_SECRET;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (
    !secret ||
    !timingSafeEqual(
      digest(request.headers.get("authorization") ?? ""),
      digest(`Bearer ${secret}`),
    )
  )
    return new Response("Unauthorized", { status: 401 });
  return Response.json({ completed: await retryPendingDeletions() });
}
