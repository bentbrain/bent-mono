import { applySchema } from "./apply-schema";
import postgres from "postgres";
import { Pool, setDatabaseForTests } from "../src/server/db";
import {
  forgetContractForTests,
  storeContractForTests,
} from "./stored-contract";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { appContract } from "@bent/fitness-contracts";
import { defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import {
  bearer,
  configure,
  installClerkFake,
  iosClient,
  resource,
} from "./clerk-fake";
import { isolatedSchema } from "./isolated-schema";
import { memoryPhotoObjects } from "./memory-photo-objects";

const fake = installClerkFake();
const {
  deleteFitnessAccount,
  handleDeletionCron,
  hasPendingDeletion,
  recoverDeletion,
} = await import("../src/server/account-deletion");
const { handleRecordsLoad, handleRecordSave } =
  await import("../src/server/app-api");
const { joinBeta } = await import("../src/server/beta");
const { saveRecord } = await import("../src/server/store");
const { raiseStored } = await import("../scripts/contract-raise");
const { setPhotoObjectsForTests } = await import("../src/server/photo-objects");
const { photoSave } = await import("../src/server/photo-store");
const { handleContractStatus } = await import("../src/server/contract");
const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
const isolated = isolatedSchema("fitness_deletion", { database: true });
/** The tables a records contract shapes that seed() fills. */
const recordTables = [
  "fitness_records",
  "fitness_operations",
  "fitness_plan_proposals",
];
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
  await applySchema(isolated.pool());
});

afterAll(async () => {
  if (!configured) return;
  await isolated.drop();
});

beforeEach(() => fake.reset());

async function seed(owner: string, sql = isolated.pool()) {
  fake.users.set(owner, { email: owner + "@example.com", verified: true });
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

async function expectStoredRows(
  owner: string,
  count: number,
  sql = isolated.pool(),
) {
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
    const state = "ab".repeat(24);
    const other = "user_deletion_other_fixture";
    await seed(owner);
    await seed(other);
    fake.browserUser = owner;
    fake.browserRecentlyVerified = true;
    fake.userDeletionFails = true;

    try {
      expect(await deleteFitnessAccount(owner, state)).toEqual({
        pending: true,
      });
      expect(await recoverDeletion(owner, state)).toEqual({ complete: false });
      expect(await recoverDeletion(other, state)).toBeNull();
      expect(await recoverDeletion(owner, "cd".repeat(24))).toBeNull();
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

      expect(await hasPendingDeletion(owner)).toBe(true);
      fake.userDeletionFails = false;
      const previousSecret = process.env.CRON_SECRET;
      process.env.CRON_SECRET = "test-deletion-cron-secret";
      try {
        const noSecret = await handleDeletionCron(
          new Request("http://localhost"),
        );
        expect(noSecret.status).toBe(401);
        expect(await hasPendingDeletion(owner)).toBe(true);
        const retry = await handleDeletionCron(
          new Request("http://localhost", {
            headers: { authorization: "Bearer test-deletion-cron-secret" },
          }),
        );
        expect(await retry.json()).toEqual({ completed: 1 });
      } finally {
        if (previousSecret === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = previousSecret;
      }
      expect(await hasPendingDeletion(owner)).toBe(false);
      fake.browserUser = "";
      expect(await recoverDeletion(owner, state)).toEqual({ complete: true });
      await isolated.pool()`UPDATE fitness_account_deletion_receipts SET expires_at = now()`;
      expect(await recoverDeletion(owner, state)).toBeNull();
      fake.browserUser = owner;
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
  "erasure, its receipt and the Clerk retry use Fitness's schema, whatever the connection's search_path or temporary tables",
  async () => {
    const owner = "user_deletion_shadowed";
    const state = "9a".repeat(24);
    const suite = isolated.schema;
    const shadow = "fitness_shadow_" + crypto.randomUUID().replaceAll("-", "");
    const url = isolated.databaseUrl;
    const connect = (search_path: string) =>
      postgres(url, {
        max: 1,
        prepare: false,
        onnotice: () => undefined,
        connection: { search_path },
      });
    await isolated.pool().unsafe(`CREATE SCHEMA ${shadow}`);
    // A whole Fitness installation, holding the same account, earlier on
    // the runtime's search_path, and temporary tables for the deletion
    // digest, the pending Clerk deletions and the records, which Postgres
    // searches first unless the path puts them last.
    const installation = connect(shadow);
    const runtime = connect(`${shadow}, ${suite}`);
    try {
      await applySchema(installation);
      await seed(owner, installation);
      await seed(owner);
      await runtime.unsafe(`
        CREATE TEMP TABLE fitness_account_deletions (LIKE ${suite}.fitness_account_deletions INCLUDING ALL);
        CREATE TEMP TABLE fitness_pending_clerk_deletions (LIKE ${suite}.fitness_pending_clerk_deletions INCLUDING ALL);
        CREATE TEMP TABLE fitness_records (LIKE ${suite}.fitness_records INCLUDING ALL)`);
      setDatabaseForTests(runtime, suite);
      fake.browserUser = owner;
      fake.browserRecentlyVerified = true;
      fake.userDeletionFails = true;
      expect(await deleteFitnessAccount(owner, state)).toEqual({
        pending: true,
      });
      expect(await hasPendingDeletion(owner)).toBe(true);
      expect(await recoverDeletion(owner, state)).toEqual({ complete: false });
      fake.userDeletionFails = false;
      const previousSecret = process.env.CRON_SECRET;
      process.env.CRON_SECRET = "test-deletion-cron-secret";
      try {
        const retry = await handleDeletionCron(
          new Request("http://localhost", {
            headers: { authorization: "Bearer test-deletion-cron-secret" },
          }),
        );
        expect(await retry.json()).toEqual({ completed: 1 });
      } finally {
        if (previousSecret === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = previousSecret;
      }
      expect(await hasPendingDeletion(owner)).toBe(false);
      setDatabaseForTests(isolated.pool());
      await expectStoredRows(owner, 0);
      const [digest] = await isolated.pool()`
        SELECT count(*)::int AS rows FROM fitness_account_deletions
        WHERE owner_digest = sha256(convert_to(${owner}, 'UTF8'))`;
      expect(digest?.rows).toBe(1);
      // The other installation and the temporary tables are untouched.
      await expectStoredRows(owner, 1, installation);
      for (const table of [
        "fitness_account_deletions",
        "fitness_account_deletion_receipts",
        "fitness_pending_clerk_deletions",
      ]) {
        const [row] =
          await installation`SELECT count(*)::int AS rows FROM ${installation(table)}`;
        expect(row?.rows).toBe(0);
      }
      for (const table of [
        "fitness_account_deletions",
        "fitness_pending_clerk_deletions",
        "fitness_records",
      ]) {
        const [row] = await runtime.unsafe(
          `SELECT count(*)::int AS rows FROM pg_temp.${table}`,
        );
        expect(row?.rows).toBe(0);
      }
    } finally {
      setDatabaseForTests(isolated.pool());
      fake.users.delete(owner);
      await runtime.end();
      await installation.end();
      await isolated.pool().unsafe(`DROP SCHEMA ${shadow} CASCADE`);
    }
  },
);

test.skipIf(!configured)(
  "deletion refuses, erasing nothing, while a newer release stores the records or the database holds no contract",
  async () => {
    const owner = "user_deletion_contract";
    await seed(owner);
    fake.browserUser = owner;
    fake.browserRecentlyVerified = true;
    try {
      await storeContractForTests(10);
      expect(await deleteFitnessAccount(owner)).toEqual({
        error:
          "Fitness has been updated. Reload this page, then delete your account again.",
      });
      await expectStoredRows(owner, 1);
      await forgetContractForTests();
      expect(await deleteFitnessAccount(owner)).toEqual({
        error: "Fitness can't read its records contract. Try again shortly.",
      });
      await expectStoredRows(owner, 1);
      expect(fake.deletedUsers.has(owner)).toBe(false);
    } finally {
      await storeContractForTests(4);
      fake.users.delete(owner);
    }
  },
);

test.skipIf(!configured)(
  "routes a pending beta account to its deletion status and refuses native records",
  async () => {
    const owner = "user_deletion_beta_fixture";
    const previous = { ...process.env };
    await seed(owner);
    try {
      configure(isolated.url);
      process.env.FITNESS_PUBLIC_SIGNUP = "enabled";
      process.env.FITNESS_TESTFLIGHT_URL =
        "https://testflight.apple.com/join/Synthetic123";
      fake.browserUser = owner;
      fake.browserRecentlyVerified = true;
      const join = await joinBeta();
      expect(join.headers.get("location")).toBe(
        process.env.FITNESS_TESTFLIGHT_URL,
      );
      fake.userDeletionFails = true;
      expect(await deleteFitnessAccount(owner)).toEqual({ pending: true });
      const redirect = await joinBeta();
      expect(redirect.headers.get("location")).toBe("/delete-account");
      const token = "oat_pending_eraser";
      fake.oauth.set(token, {
        userId: owner,
        clientId: iosClient,
        aud: resource,
        scopes: ["fitness:read", "fitness:write"],
      });
      const headers = { "X-Fitness-Contract": String(appContract) };
      const body = JSON.stringify({
        id: settingsId,
        revision: 0,
        operationId: crypto.randomUUID(),
        data: defaultSettings("2026-11-30", "Australia/Brisbane"),
      });
      const responses = await Promise.all([
        handleRecordsLoad(bearer(token, { headers })),
        handleRecordSave(bearer(token, { method: "POST", body, headers })),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          error: "Your Fitness account deletion is in progress.",
        });
      }
      fake.userDeletionFails = false;
      expect(await deleteFitnessAccount(owner)).toEqual({ deleted: true });
    } finally {
      for (const key of Object.keys(process.env))
        if (!(key in previous)) delete process.env[key];
      Object.assign(process.env, previous);
      fake.users.delete(owner);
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

test.skipIf(!configured)(
  "erases the owner after migration to records contract 5",
  async () => {
    const owner = "user_contract_five_deleted";
    const other = "user_contract_five_untouched";
    await seed(owner);
    await seed(other);
    fake.browserUser = owner;
    fake.browserRecentlyVerified = true;
    try {
      await storeContractForTests(5);
      expect(await deleteFitnessAccount(owner)).toEqual({ deleted: true });
      const sql = isolated.pool();
      for (const table of recordTables) {
        const rows =
          await sql`SELECT owner_id FROM ${sql(table)} WHERE owner_id IN (${owner}, ${other})`;
        expect(rows.map((row) => row.owner_id)).toEqual([other]);
      }
    } finally {
      await storeContractForTests(4);
      fake.users.delete(owner);
      fake.users.delete(other);
    }
  },
);

test.skipIf(!configured)(
  "removes the account's photos from the photo bucket, and reports deletion pending until they're gone",
  async () => {
    const owner = "user_deletion_bucket_fixture";
    const other = "user_deletion_bucket_other";
    const state = "5c".repeat(24);
    const memory = memoryPhotoObjects();
    setPhotoObjectsForTests(memory.store);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString(
      "base64",
    );
    const previousSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-deletion-cron-secret";
    const sql = isolated.pool();
    try {
      await seed(owner);
      await seed(other);
      for (const who of [owner, owner, other])
        await photoSave(who, {
          id: crypto.randomUUID(),
          name: "Rack",
          type: "image/png",
          base64: png,
        });
      expect(memory.objects.size).toBe(3);
      const [theirs] =
        await sql`SELECT object_key FROM fitness_photos WHERE owner_id=${other} AND object_key IS NOT NULL`;
      fake.browserUser = owner;
      fake.browserRecentlyVerified = true;
      memory.failing.remove = true;
      expect(await deleteFitnessAccount(owner, state)).toEqual({
        pending: true,
      });
      // The rows are erased and Clerk's sign-in removed; the objects wait.
      await expectStoredRows(owner, 0);
      expect(fake.deletedUsers.has(owner)).toBe(true);
      // The request stays pending, as earlier releases read it, until the
      // objects are gone.
      expect(await hasPendingDeletion(owner)).toBe(true);
      expect(await recoverDeletion(owner, state)).toEqual({ complete: false });
      expect(memory.objects.size).toBe(3);
      const waiting =
        await sql`SELECT object_key FROM fitness_pending_photo_deletions WHERE owner_id=${owner}`;
      expect(waiting.length).toBe(2);
      expect(waiting.map((row) => String(row.object_key))).not.toContain(
        theirs?.object_key,
      );

      memory.failing.remove = false;
      await sql`UPDATE fitness_pending_photo_deletions SET retry_at = now()`;
      const retry = await handleDeletionCron(
        new Request("http://localhost", {
          headers: { authorization: "Bearer test-deletion-cron-secret" },
        }),
      );
      expect(await retry.json()).toEqual({ completed: 1 });
      expect([...memory.objects.keys()]).toEqual([String(theirs?.object_key)]);
      expect(await hasPendingDeletion(owner)).toBe(false);
      expect(await recoverDeletion(owner, state)).toEqual({ complete: true });

      // When the bucket answers at once, deletion completes at once.
      fake.browserUser = other;
      expect(await deleteFitnessAccount(other)).toEqual({ deleted: true });
      expect(memory.objects.size).toBe(0);
      const left =
        await sql`SELECT 1 FROM fitness_pending_photo_deletions LIMIT 1`;
      expect(left.length).toBe(0);
    } finally {
      setPhotoObjectsForTests();
      if (previousSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previousSecret;
      fake.users.delete(owner);
      fake.users.delete(other);
    }
  },
);

test.skipIf(!configured)(
  "a restricted runtime role can erase data, recover receipts and retry Clerk deletion",
  async () => {
    const owner = "user_restricted_deletion";
    const other = "user_restricted_untouched";
    const state = "ef".repeat(24);
    const admin = isolated.pool();
    const url = new URL(isolated.url);
    const schema = url.searchParams.get("search_path");
    if (!schema)
      throw new Error("Use an isolated schema for the restricted role.");
    const role = "fitness_erase_" + crypto.randomUUID().replaceAll("-", "");
    const previousSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-deletion-cron-secret";
    await seed(owner);
    await seed(other);
    await admin`CREATE ROLE ${admin(role)} LOGIN PASSWORD 'synthetic'`;
    url.username = role;
    url.password = "synthetic";
    const runtime = postgres(url.href, { max: 2, prepare: false });
    try {
      // Grant only the privileges documented for records and deletion.
      await admin`GRANT USAGE ON SCHEMA ${admin(schema)} TO ${admin(role)}`;
      await admin`GRANT SELECT, UPDATE (singleton) ON fitness_records_contract TO ${admin(role)}`;
      await admin`GRANT INSERT, UPDATE ON fitness_health_samples TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_accounts, fitness_records, fitness_operations, fitness_plan_proposals TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT ON fitness_account_deletions TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, DELETE ON fitness_account_deletion_receipts TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_pending_clerk_deletions TO ${admin(role)}`;
      await admin`GRANT SELECT, DELETE ON fitness_photos, fitness_health_samples, fitness_device_enrollments,
      fitness_device_sequences, fitness_device_issuance_leases TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_illustration_reports, fitness_pending_photo_deletions TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT ON fitness_photo_bucket TO ${admin(role)}`;
      await admin`GRANT INSERT ON fitness_photos TO ${admin(role)}`;
      setDatabaseForTests(runtime);
      fake.browserUser = owner;
      fake.browserRecentlyVerified = true;
      fake.userDeletionFails = true;
      expect(await deleteFitnessAccount(owner, state)).toEqual({
        pending: true,
      });
      expect(await recoverDeletion(owner, state)).toEqual({ complete: false });
      await expectStoredRows(owner, 0);
      await expectStoredRows(other, 1);

      // Only the test's admin connection forces a receipt to expire.
      await admin`INSERT INTO fitness_account_deletion_receipts(state_digest, owner_digest, expires_at)
      VALUES(sha256(convert_to('expired receipt', 'UTF8')), sha256(convert_to(${other}, 'UTF8')), now())`;
      fake.browserUser = "";
      fake.userDeletionFails = false;
      const response = await handleDeletionCron(
        new Request("http://localhost", {
          headers: { authorization: "Bearer test-deletion-cron-secret" },
        }),
      );
      expect(await response.json()).toEqual({ completed: 1 });
      expect(fake.deletedUsers).toEqual(new Set([owner]));
      expect(await recoverDeletion(owner, state)).toEqual({ complete: true });
      const expired =
        await admin`SELECT 1 FROM fitness_account_deletion_receipts WHERE expires_at <= now()`;
      expect(expired.length).toBe(0);
    } finally {
      setDatabaseForTests(admin);
      await runtime.end();
      await admin`DROP OWNED BY ${admin(role)}`;
      await admin`DROP ROLE ${admin(role)}`;
      if (previousSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previousSecret;
      fake.users.delete(owner);
      fake.users.delete(other);
    }
  },
);

test.skipIf(!configured)(
  "a restricted runtime role erases accounts and retries Clerk deletion before and after a raise",
  async () => {
    const before = "user_raised_before";
    const after = "user_raised_after";
    const other = "user_raised_untouched";
    const admin = isolated.pool();
    const url = new URL(isolated.url);
    const schema = isolated.schema;
    const role = "fitness_raised_" + crypto.randomUUID().replaceAll("-", "");
    for (const owner of [before, after, other]) await seed(owner);
    await admin`CREATE ROLE ${admin(role)} LOGIN PASSWORD 'synthetic'`;
    url.username = role;
    url.password = "synthetic";
    const runtime = postgres(url.href, { max: 2, prepare: false });
    const previousSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-deletion-cron-secret";
    const cron = async () =>
      (await (
        await handleDeletionCron(
          new Request("http://localhost", {
            headers: { authorization: "Bearer test-deletion-cron-secret" },
          }),
        )
      ).json()) as unknown;
    const remaining = async (owner: string) => {
      const found: string[] = [];
      for (const table of [...recordTables, "fitness_accounts"]) {
        const [row] =
          await admin`SELECT count(*)::int AS rows FROM ${admin(table)} WHERE owner_id=${owner}`;
        if (row?.rows) found.push(table);
      }
      return found;
    };
    try {
      // The documented grants, made while Fitness stores contract 4.
      await admin`GRANT USAGE ON SCHEMA ${admin(schema)} TO ${admin(role)}`;
      await admin`GRANT SELECT, UPDATE (singleton) ON fitness_records_contract TO ${admin(role)}`;
      await admin`GRANT INSERT, UPDATE ON fitness_health_samples TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_accounts, fitness_records, fitness_operations, fitness_plan_proposals TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT ON fitness_account_deletions TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, DELETE ON fitness_account_deletion_receipts TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_pending_clerk_deletions TO ${admin(role)}`;
      await admin`GRANT SELECT, DELETE ON fitness_photos, fitness_health_samples, fitness_device_enrollments,
      fitness_device_sequences, fitness_device_issuance_leases TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_illustration_reports, fitness_pending_photo_deletions TO ${admin(role)}`;
      await admin`GRANT SELECT, INSERT ON fitness_photo_bucket TO ${admin(role)}`;
      await admin`GRANT INSERT ON fitness_photos TO ${admin(role)}`;
      setDatabaseForTests(runtime);
      // Before the raise: erased, with Clerk's deletion left to the retry.
      fake.browserUser = before;
      fake.browserRecentlyVerified = true;
      fake.userDeletionFails = true;
      expect(await deleteFitnessAccount(before)).toEqual({ pending: true });
      expect(await remaining(before)).toEqual([]);
      fake.userDeletionFails = false;
      expect(await raiseStored(new Pool(admin), 5, 15)).toEqual({
        before: 4,
        after: 5,
      });
      expect((await handleContractStatus()).status).toBe(200);
      // After it: the retry finishes, and a new deletion erases at once.
      expect(await cron()).toEqual({ completed: 1 });
      expect(await hasPendingDeletion(before)).toBe(false);
      fake.browserUser = after;
      expect(await deleteFitnessAccount(after)).toEqual({ deleted: true });
      expect(await remaining(after)).toEqual([]);
      expect(await remaining(other)).toEqual([
        ...recordTables,
        "fitness_accounts",
      ]);
    } finally {
      if (previousSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previousSecret;
      setDatabaseForTests(admin);
      await runtime.end();
      await storeContractForTests(4);
      await admin`DROP OWNED BY ${admin(role)}`;
      await admin`DROP ROLE ${admin(role)}`;
      for (const owner of [before, after, other]) fake.users.delete(owner);
    }
  },
);
