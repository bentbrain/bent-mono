import { auth, clerkClient } from "@clerk/tanstack-react-start/server";
import { reverificationError } from "@clerk/shared/authorization-errors";
import { clerkNotFound } from "./auth";
import { database } from "./db";

async function eraseFitnessData(owner: string) {
  await database().begin(async (sql) => {
    await sql`SET LOCAL lock_timeout = '5s'`;
    await sql`SET LOCAL statement_timeout = '15s'`;
    // The account INSERT trigger takes the same lock, so a write either
    // finishes before erasure or sees the digest and cannot recreate data.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${owner}, 171141942))`;
    await sql`INSERT INTO fitness_account_deletions(owner_digest) VALUES(sha256(convert_to(${owner}, 'UTF8'))) ON CONFLICT DO NOTHING`;
    await sql`DELETE FROM fitness_illustration_reports WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_plan_proposals WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_device_sequences WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_device_enrollments WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_device_issuance_leases WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_health_samples WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_photos WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_operations WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_records WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_accounts WHERE owner_id=${owner}`;
  });
}

/** Deletes the reverified browser account the person explicitly confirmed. */
export async function deleteFitnessAccount(owner: string) {
  const { userId, has, actor } = await auth();
  if (!userId || userId !== owner || actor)
    return { error: "Sign in as the Fitness account you want to delete." };
  if (!has?.({ reverification: "strict" }))
    return reverificationError("strict");

  try {
    await eraseFitnessData(userId);
  } catch (error) {
    console.error("fitness.account.erase_failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    return {
      error: "Fitness could not confirm that your data was deleted. Try again.",
    };
  }

  try {
    await clerkClient().users.deleteUser(userId);
    return { deleted: true };
  } catch (error) {
    if (clerkNotFound(error)) return { deleted: true };
    console.error("fitness.account.clerk_delete_failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
  }
  return {
    error:
      "Your Fitness data was deleted. Try again to finish deleting your sign-in.",
  };
}
