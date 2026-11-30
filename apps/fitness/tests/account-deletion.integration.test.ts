import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import { installClerkFake } from "./clerk-fake";
import { isolatedSchema } from "./isolated-schema";

const fake = installClerkFake();
const { deleteFitnessAccount } = await import("../src/server/account-deletion");
const { saveRecord } = await import("../src/server/store");
const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
const isolated = isolatedSchema("fitness_deletion");
const tables = [
  "fitness_accounts",
  "fitness_records",
  "fitness_operations",
  "fitness_photos",
  "fitness_health_samples",
  "fitness_device_enrollments",
  "fitness_device_issuance_leases",
  "fitness_device_sequences",
  "fitness_plan_proposals",
  "fitness_illustration_reports",
];

beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  await isolated
    .pool()
    .unsafe(await Bun.file(new URL("../schema.sql", import.meta.url)).text());
});

afterAll(async () => {
  if (!configured) return;
  await isolated.drop();
});

beforeEach(() => fake.reset());

async function seed(owner: string) {
  fake.users.set(owner, { email: owner + "@example.com", verified: true });
  const sql = isolated.pool();
  const id = crypto.randomUUID();
  await sql`INSERT INTO fitness_accounts(owner_id) VALUES(${owner})`;
  await sql`INSERT INTO fitness_records(owner_id, id, revision, data) VALUES(${owner}, ${id}, 1, '{}'::jsonb)`;
  await sql`INSERT INTO fitness_operations(owner_id, id, fingerprint, result) VALUES(${owner}, ${id}, 'synthetic', '{}'::jsonb)`;
  await sql`INSERT INTO fitness_photos(owner_id, id, name, content_type, bytes) VALUES(${owner}, ${id}, 'dummy.png', 'image/png', decode('01', 'hex'))`;
  await sql`INSERT INTO fitness_health_samples(owner_id, sample, record_id, record_date, matched) VALUES(${owner}, 'synthetic', ${id}, current_date, false)`;
  await sql`INSERT INTO fitness_device_enrollments(owner_id, token_digest, installation_id, attempt_id) VALUES(${owner}, encode(sha256(convert_to(${owner}, 'UTF8')), 'hex'), ${id}, ${id})`;
  await sql`INSERT INTO fitness_device_issuance_leases(owner_id, holder, expires_at) VALUES(${owner}, ${id}, now())`;
  await sql`INSERT INTO fitness_device_sequences(owner_id, installation_id, max_seen) VALUES(${owner}, ${id}, 1)`;
  await sql`INSERT INTO fitness_plan_proposals(owner_id, id, plan) VALUES(${owner}, ${id}, '{}'::jsonb)`;
  await sql`INSERT INTO fitness_illustration_reports(owner_id, exercise, revision, reason) VALUES(${owner}, 'squat', '0000000000', 'labels')`;
}

async function expectStoredRows(owner: string, count: number) {
  const sql = isolated.pool();
  for (const table of tables) {
    const rows = await sql`SELECT 1 FROM ${sql(table)} WHERE owner_id=${owner}`;
    expect(rows.length).toBe(count);
  }
}

test.skipIf(!configured)(
  "requires recent sign-in from the requested owner",
  async () => {
    const owner = "user_deletion_auth_fixture";
    await seed(owner);
    expect(await deleteFitnessAccount(owner)).toMatchObject({
      error: expect.any(String),
    });
    fake.browserUser = owner;
    expect(await deleteFitnessAccount(owner)).toMatchObject({
      clerk_error: { reason: "reverification-error" },
    });
    fake.browserRecentlyVerified = true;
    expect(await deleteFitnessAccount("user_another")).toMatchObject({
      error: expect.any(String),
    });
    fake.impersonating = true;
    expect(await deleteFitnessAccount(owner)).toMatchObject({
      error: expect.any(String),
    });
    expect(fake.deletedUsers.size).toBe(0);
    await expectStoredRows(owner, 1);
    fake.users.delete(owner);
  },
);

test.skipIf(!configured)(
  "erases all of the owner's stored data and retries Clerk deletion safely",
  async () => {
    const owner = "user_deletion_purge_fixture";
    const other = "user_deletion_other_fixture";
    await seed(owner);
    await seed(other);
    fake.browserUser = owner;
    fake.browserRecentlyVerified = true;
    fake.userDeletionFails = true;

    try {
      expect(await deleteFitnessAccount(owner)).toMatchObject({
        error:
          "Your Fitness data was deleted. Try again to finish deleting your sign-in.",
      });
      expect(fake.users.has(owner)).toBe(true);
      await expectStoredRows(owner, 0);
      await expectStoredRows(other, 1);

      await expect(
        saveRecord(owner, {
          id: settingsId,
          revision: 0,
          operationId: crypto.randomUUID(),
          data: defaultSettings("2026-11-30", "Australia/Brisbane"),
        }),
      ).rejects.toThrow("This Fitness account has been deleted.");

      fake.userDeletionFails = false;
      expect(await deleteFitnessAccount(owner)).toEqual({ deleted: true });
      expect(fake.deletedUsers).toEqual(new Set([owner]));
      expect(fake.users.has(other)).toBe(true);
      expect(await deleteFitnessAccount(owner)).toEqual({ deleted: true });
      await expectStoredRows(other, 1);
    } finally {
      fake.users.delete(owner);
      fake.users.delete(other);
    }
  },
);

test.skipIf(!configured)(
  "blocks a save that reaches the account while deletion holds the lock",
  async () => {
    const owner = "user_deletion_race_fixture";
    await seed(owner);
    fake.browserUser = owner;
    fake.browserRecentlyVerified = true;
    const sql = isolated.pool();
    const rowLocked = Promise.withResolvers<void>();
    const releaseRow = Promise.withResolvers<void>();
    const olderTransaction = sql.begin(async (tx) => {
      await tx`SELECT owner_id FROM fitness_accounts WHERE owner_id=${owner} FOR UPDATE`;
      rowLocked.resolve();
      await releaseRow.promise;
    });
    await rowLocked.promise;
    const deleting = deleteFitnessAccount(owner);

    try {
      // The older transaction keeps DELETE open after the erasure changes
      // have been made. Start the stale write while the digest is uncommitted.
      const deadline = performance.now() + 3000;
      let lockHeld = false;
      while (!lockHeld && performance.now() < deadline) {
        const [status] =
          await sql`SELECT NOT pg_try_advisory_xact_lock(hashtextextended(${owner}, 171141942)) AS held`;
        lockHeld = status?.held === true;
        if (!lockHeld) await Bun.sleep(10);
      }
      expect(lockHeld).toBe(true);
      const stale = saveRecord(owner, {
        id: settingsId,
        revision: 0,
        operationId: crypto.randomUUID(),
        data: defaultSettings("2026-11-30", "Australia/Brisbane"),
      });
      releaseRow.resolve();
      await expect(stale).rejects.toThrow(
        "This Fitness account has been deleted.",
      );
      expect(await deleting).toEqual({ deleted: true });
      await expectStoredRows(owner, 0);
    } finally {
      releaseRow.resolve();
      await Promise.allSettled([olderTransaction, deleting]);
      fake.users.delete(owner);
    }
  },
);
