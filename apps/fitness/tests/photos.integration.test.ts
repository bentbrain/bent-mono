import { applySchema } from "./apply-schema";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  bearer as fakeBearer,
  configure,
  installClerkFake,
  iosClient,
  resource,
  syntheticOwner,
} from "./clerk-fake";
import postgres from "postgres";
import { isolatedSchema } from "./isolated-schema";
import { memoryPhotoObjects } from "./memory-photo-objects";
import type { PhotoObjects } from "../src/server/photo-objects";

const fake = installClerkFake();
const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
const isolated = isolatedSchema("fitness_photos");
if (configured) configure(process.env.FITNESS_TEST_DATABASE_URL ?? "");
const environment = { ...process.env };
const { database, setDatabaseForTests } = await import("../src/server/db");
const { handleContractStatus } = await import("../src/server/contract");
const { handleDeletionCron } = await import("../src/server/account-deletion");
const api = await import("../src/server/app-api");
const { PhotoList, appContract } = await import("@bent/fitness-contracts");
const { setPhotoObjectsForTests, photosUnavailableMessage } =
  await import("../src/server/photo-objects");
const {
  movePhotoToBucket,
  photoSave,
  removeDuePhotoObjects,
  removeOwnerPhotoObjects,
} = await import("../src/server/photo-store");
const { movePhotos } = await import("../scripts/photos-to-r2");

const owner = syntheticOwner.id;
const other = "user_photos_other_owner";
const png = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
]);
const pngBase64 = png.toString("base64");

function token() {
  const value = "oat_" + crypto.randomUUID();
  fake.oauth.set(value, {
    userId: owner,
    clientId: iosClient,
    scopes: ["openid", "offline_access", "fitness:read", "fitness:write"],
    aud: resource,
  });
  return value;
}
function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("X-Fitness-Contract", String(appContract));
  if (init.body) headers.set("content-type", "application/json");
  return fakeBearer(token(), { ...init, headers }, path);
}
const upload = (id: string, name = "Rack", base64 = pngBase64) =>
  api.handlePhotoUpload(
    request("/api/app/photos", {
      method: "POST",
      body: JSON.stringify({ id, name, type: "image/png", base64 }),
    }),
  );
const read = (id: string) =>
  api.handlePhotoRead(request(`/api/app/photos/${id}`), id);
const remove = (id: string) =>
  api.handlePhotoDelete(
    request(`/api/app/photos/${id}`, { method: "DELETE" }),
    id,
  );
const list = async () =>
  PhotoList.parse(
    await (await api.handlePhotoList(request("/api/app/photos"))).json(),
  ).photos;
async function rows(who = owner) {
  return [
    ...(await database()<
      { id: string; bytes: Uint8Array | null; object_key: string | null }[]
    >`SELECT id::text AS id, bytes, object_key FROM fitness_photos WHERE owner_id=${who} ORDER BY created_at`),
  ];
}
async function queued() {
  return [
    ...(await database()<
      { object_key: string; owner_id: string; upload_id: string | null }[]
    >`SELECT object_key, owner_id, upload_id::text AS upload_id FROM fitness_pending_photo_deletions ORDER BY created_at`),
  ];
}
/** Ends every reservation's window, as an hour passing would. */
async function endWindows() {
  await database()`UPDATE fitness_pending_photo_deletions SET retry_at = now()`;
}
/** A photo saved before the photo bucket, as earlier deployments write it. */
async function legacyPhoto(who: string, name = "Bench", bytes = png) {
  const id = crypto.randomUUID();
  await database()`INSERT INTO fitness_accounts(owner_id) VALUES(${who}) ON CONFLICT DO NOTHING`;
  await database()`INSERT INTO fitness_photos(owner_id,id,name,content_type,bytes) VALUES(${who},${id},${name},'image/png',${bytes})`;
  return id;
}

/**
 * A login role with `USAGE` on the schema and exactly the grant blocks
 * README.md documents for the runtime role.
 */
async function runtimeRole() {
  const admin = database();
  const readme = await Bun.file(
    new URL("../README.md", import.meta.url),
  ).text();
  const grants = [...readme.matchAll(/```sql\n([\s\S]*?)```/g)].map(
    (match) => match[1] ?? "",
  );
  if (grants.length !== 2)
    throw new Error("README.md documents two blocks of runtime grants.");
  const role = "fitness_runtime_" + crypto.randomUUID().replaceAll("-", "");
  await admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'synthetic';
    GRANT USAGE ON SCHEMA ${isolated.schema} TO ${role}`);
  for (const block of grants)
    await admin.unsafe(block.replaceAll("fitness_runtime", role));
  const url = new URL(isolated.url);
  url.username = role;
  url.password = "synthetic";
  const sql = postgres(url.href, {
    max: 2,
    prepare: false,
    onnotice: () => undefined,
  });
  return {
    role,
    sql,
    async end() {
      await sql.end();
      await admin.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    },
  };
}
const recorded = async () =>
  (await database()`SELECT location FROM fitness_photo_bucket`).map(
    (row) => row.location as string,
  );

let memory = memoryPhotoObjects();
beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  await applySchema(database());
});
afterAll(async () => {
  setPhotoObjectsForTests();
  if (configured) await isolated.drop();
});
beforeEach(async () => {
  fake.reset();
  Object.assign(process.env, environment);
  memory = memoryPhotoObjects();
  setPhotoObjectsForTests(memory.store);
  if (!configured) return;
  await database()`DELETE FROM fitness_photos`;
  await database()`DELETE FROM fitness_pending_photo_deletions`;
  await database()`DELETE FROM fitness_photo_bucket`;
});
afterEach(() => setPhotoObjectsForTests());

describe.skipIf(!configured)("equipment photos in the photo bucket", () => {
  test("uploads, lists, reads and removes a photo through the bucket", async () => {
    const id = crypto.randomUUID();
    expect(await (await upload(id)).json()).toEqual({ saved: true });
    const [row] = await rows();
    expect(row?.bytes).toBeNull();
    expect(row?.object_key).toMatch(/^photos\/[0-9a-f]{64}$/);
    expect([...memory.objects.keys()]).toEqual([row?.object_key ?? ""]);
    expect(memory.objects.get(row?.object_key ?? "")?.type).toBe("image/png");
    expect(await queued()).toEqual([]);
    expect(await list()).toEqual([{ id, name: "Rack", type: "image/png" }]);

    const response = await read(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-security-policy")).toContain(
      "sandbox",
    );
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);

    expect(await (await remove(id)).json()).toEqual({ deleted: true });
    expect(await rows()).toEqual([]);
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
    expect((await read(id)).status).toBe(404);
  });

  test("a retried upload saves once and leaves one object", async () => {
    const id = crypto.randomUUID();
    expect((await upload(id)).status).toBe(200);
    expect(await (await upload(id, "Renamed")).json()).toEqual({
      saved: true,
    });
    expect(await list()).toEqual([{ id, name: "Rack", type: "image/png" }]);
    expect(memory.objects.size).toBe(1);
    // An upload that finds the photo saved while it wrote discards its copy.
    memory.hooks.beforePut = async () => {
      memory.hooks.beforePut = undefined;
      await photoSave(owner, {
        id: second,
        name: "First",
        type: "image/png",
        base64: pngBase64,
      });
    };
    const second = crypto.randomUUID();
    expect(await (await upload(second, "Second")).json()).toEqual({
      saved: true,
    });
    expect((await list()).map((photo) => photo.name)).toEqual([
      "Rack",
      "First",
    ]);
    expect(memory.objects.size).toBe(2);
    expect(await queued()).toEqual([]);
  });

  test("keeps the size, type and 20-photo limits", async () => {
    const wrong = await upload(
      crypto.randomUUID(),
      "Note",
      Buffer.from("not an image").toString("base64"),
    );
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toMatchObject({
      error: "Choose a JPEG, PNG or WebP photo under 2 MB.",
    });
    // One byte over 2 MB, which the upload schema still accepts.
    const large = Buffer.concat([
      png,
      Buffer.alloc(2 * 1024 * 1024 + 1 - png.length),
    ]);
    await expect(
      photoSave(owner, {
        id: crypto.randomUUID(),
        name: "Large",
        type: "image/png",
        base64: large.toString("base64"),
      }),
    ).rejects.toThrow("Choose a JPEG, PNG or WebP photo under 2 MB.");
    for (let i = 0; i < 19; i++)
      expect((await upload(crypto.randomUUID(), `Photo ${i}`)).status).toBe(
        200,
      );
    // A photo saved before the bucket counts toward the limit.
    await legacyPhoto(owner);
    const refused = await upload(crypto.randomUUID(), "One too many");
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      error:
        "Keep up to 20 equipment photos. Remove a photo before adding another.",
    });
    expect(memory.objects.size).toBe(19);
    expect(await queued()).toEqual([]);
  });

  test("an upload the bucket refuses saves nothing, and its object stays queued until its window ends", async () => {
    memory.failing.put = true;
    const response = await upload(crypto.randomUUID());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: photosUnavailableMessage,
      code: "server_error",
    });
    expect(await rows()).toEqual([]);
    const [entry] = await queued();
    expect(entry?.owner_id).toBe(owner);
    expect(entry?.upload_id).toBeNull();
    // The write may still land, so cleanup waits for the window to end.
    memory.failing.put = false;
    expect(await removeDuePhotoObjects()).toBe(0);
    await endWindows();
    expect(await removeDuePhotoObjects()).toBe(1);
    expect(await queued()).toEqual([]);
  });

  test("an upload whose reservation was revoked saves nothing and leaves its object for cleanup", async () => {
    memory.hooks.beforePut = async () => {
      await database()`UPDATE fitness_pending_photo_deletions SET upload_id = NULL`;
    };
    const response = await upload(crypto.randomUUID());
    expect(response.status).toBe(500);
    expect(await rows()).toEqual([]);
    expect(memory.objects.size).toBe(1);
    expect((await queued()).length).toBe(1);
    await endWindows();
    expect(await removeDuePhotoObjects()).toBe(1);
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
  });

  test("account cleanup during an upload waits for the upload's window and reports the object as remaining", async () => {
    let remaining: boolean | undefined;
    memory.hooks.beforePut = async () => {
      memory.hooks.beforePut = undefined;
      remaining = !(await removeOwnerPhotoObjects(owner));
    };
    const response = await upload(crypto.randomUUID());
    // Revoking the reservation stops the upload naming its object.
    expect(response.status).toBe(500);
    expect(remaining).toBe(true);
    expect(await rows()).toEqual([]);
    expect(memory.objects.size).toBe(1);
    expect(await removeOwnerPhotoObjects(owner)).toBe(false);
    await endWindows();
    expect(await removeOwnerPhotoObjects(owner)).toBe(true);
    expect(memory.objects.size).toBe(0);
  });

  test("a write that starts after its reservation was cleaned up is refused and leaves nothing", async () => {
    // The request stalls past the window; cleanup then drains the
    // reservation before the write starts.
    memory.hooks.beforePut = async () => {
      memory.hooks.beforePut = undefined;
      await endWindows();
      expect(await removeDuePhotoObjects()).toBe(1);
      memory.clock.now = () => Date.now() + 2 * 60 * 60 * 1000;
    };
    expect((await upload(crypto.randomUUID())).status).toBe(503);
    expect(await rows()).toEqual([]);
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);

    const legacy = await legacyPhoto(owner);
    memory.clock.now = () => Date.now();
    memory.hooks.beforePut = async () => {
      memory.hooks.beforePut = undefined;
      await endWindows();
      expect(await removeDuePhotoObjects()).toBe(1);
      memory.clock.now = () => Date.now() + 2 * 60 * 60 * 1000;
    };
    expect(await movePhotos()).toEqual({ moved: 0, failed: 1 });
    expect(
      (await rows()).find((row) => row.id === legacy)?.bytes,
    ).not.toBeNull();
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
  });

  test("a move's reservation keeps account erasure pending until the move's object is gone", async () => {
    await legacyPhoto(owner);
    let finished: boolean | undefined;
    memory.hooks.beforePut = async () => {
      memory.hooks.beforePut = undefined;
      // Erasure removes the row after the move read it.
      await database()`DELETE FROM fitness_photos WHERE owner_id=${owner}`;
      finished = await removeOwnerPhotoObjects(owner);
    };
    // Erasure revoked the move's reservation, so the move can't finish.
    expect(await movePhotos()).toEqual({ moved: 0, failed: 1 });
    expect(finished).toBe(false);
    expect(memory.objects.size).toBe(1);
    await endWindows();
    expect(await removeOwnerPhotoObjects(owner)).toBe(true);
    expect(memory.objects.size).toBe(0);
  });

  test("erasure by earlier releases can't finish while the account has photo objects queued", async () => {
    const sql = database();
    const erase = (who: string, declared: boolean) =>
      sql.begin(async (tx) => {
        if (declared)
          await tx`SELECT set_config('fitness.photo_objects', 'removed', true)`;
        await tx`DELETE FROM fitness_photos WHERE owner_id=${who}`;
        await tx`DELETE FROM fitness_accounts WHERE owner_id=${who}`;
      });
    // Photos that keep their bytes queue nothing, so earlier releases erase
    // those accounts as before.
    await legacyPhoto(other);
    await erase(other, false);
    expect(await rows(other)).toEqual([]);

    await upload(crypto.randomUUID());
    await expect(erase(owner, false)).rejects.toThrow(
      "Fitness has been updated. Reload this page, then delete your account again.",
    );
    expect((await rows()).length).toBe(1);
    expect(await queued()).toEqual([]);
    await erase(owner, true);
    expect((await queued()).length).toBe(1);
    // A retry on an earlier release after the account row is gone still
    // queues the Clerk deletion, which is refused while objects remain.
    await expect(
      sql`INSERT INTO fitness_pending_clerk_deletions(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`,
    ).rejects.toThrow(
      "Fitness has been updated. Reload this page, then delete your account again.",
    );
    expect(await removeOwnerPhotoObjects(owner)).toBe(true);
    expect(memory.objects.size).toBe(0);
    await sql`INSERT INTO fitness_pending_clerk_deletions(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
    await sql`DELETE FROM fitness_pending_clerk_deletions WHERE owner_id=${owner}`;
  });

  test("a role with only the grants earlier releases need erases accounts as before, and meets the refusal when objects are queued", async () => {
    const sql = database();
    const role = "fitness_legacy_" + crypto.randomUUID().replaceAll("-", "");
    const url = new URL(isolated.url);
    await sql.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'synthetic'`);
    url.username = role;
    url.password = "synthetic";
    const legacy = postgres(url.href, {
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    });
    try {
      await sql.unsafe(`GRANT USAGE ON SCHEMA ${isolated.schema} TO ${role};
        GRANT SELECT, DELETE ON fitness_photos, fitness_accounts TO ${role};
        GRANT INSERT ON fitness_pending_clerk_deletions TO ${role}`);
      const erase = (who: string) =>
        legacy.begin(async (tx) => {
          await tx`DELETE FROM fitness_photos WHERE owner_id=${who}`;
          await tx`DELETE FROM fitness_accounts WHERE owner_id=${who}`;
          await tx`INSERT INTO fitness_pending_clerk_deletions(owner_id) VALUES(${who}) ON CONFLICT DO NOTHING`;
        });
      await legacyPhoto(other);
      await erase(other);
      expect(await rows(other)).toEqual([]);
      await upload(crypto.randomUUID());
      // Removing the photo needs no grant on the queue.
      await legacy`DELETE FROM fitness_photos WHERE owner_id=${owner}`;
      expect((await queued()).length).toBe(1);
      await expect(erase(owner)).rejects.toThrow(
        "Fitness has been updated. Reload this page, then delete your account again.",
      );
    } finally {
      await legacy.end();
      await sql`DELETE FROM fitness_pending_photo_deletions`;
      await sql`DELETE FROM fitness_pending_clerk_deletions`;
      await sql.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    }
  });

  test("the cleanup job of an earlier release can't finish a deletion, or report it complete, while photo objects remain", async () => {
    const sql = database();
    const state = "7d".repeat(24);
    const role = "fitness_legacy_" + crypto.randomUUID().replaceAll("-", "");
    const url = new URL(isolated.url);
    await sql.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'synthetic'`);
    url.username = role;
    url.password = "synthetic";
    const legacy = postgres(url.href, {
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    });
    try {
      // The deletion grants earlier releases document.
      await sql.unsafe(`GRANT USAGE ON SCHEMA ${isolated.schema} TO ${role};
        GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_pending_clerk_deletions TO ${role};
        GRANT SELECT, INSERT, DELETE ON fitness_account_deletion_receipts TO ${role}`);
      // This release erased the account; removing its object failed.
      await upload(crypto.randomUUID());
      memory.failing.remove = true;
      await sql.begin(async (tx) => {
        await tx`SELECT set_config('fitness.photo_objects', 'removed', true)`;
        await tx`DELETE FROM fitness_photos WHERE owner_id=${owner}`;
        await tx`INSERT INTO fitness_pending_clerk_deletions(owner_id) VALUES(${owner})`;
        await tx`INSERT INTO fitness_account_deletion_receipts(state_digest, owner_digest)
          VALUES(sha256(convert_to(${state}, 'UTF8')), sha256(convert_to(${owner}, 'UTF8')))`;
      });
      expect(await removeOwnerPhotoObjects(owner)).toBe(false);
      // The statements the earlier release's job and receipt check run.
      const claim = () => legacy`
        WITH due AS (
          SELECT owner_id FROM fitness_pending_clerk_deletions
          WHERE retry_at <= now()
          ORDER BY retry_at, owner_id
          LIMIT 10 FOR UPDATE SKIP LOCKED
        )
        UPDATE fitness_pending_clerk_deletions AS pending
          SET retry_at = now() + interval '15 minutes'
          FROM due WHERE pending.owner_id = due.owner_id
          RETURNING pending.owner_id`;
      const finish = () =>
        legacy`DELETE FROM fitness_pending_clerk_deletions WHERE owner_id=${owner}`;
      const receipt = async () =>
        (
          await legacy`SELECT EXISTS(
              SELECT 1 FROM fitness_pending_clerk_deletions WHERE owner_id=${owner}
            ) AS pending
            FROM fitness_account_deletion_receipts
            WHERE state_digest=sha256(convert_to(${state}, 'UTF8'))
              AND owner_digest=sha256(convert_to(${owner}, 'UTF8'))
              AND expires_at > now()`
        )[0]?.pending;
      expect((await claim()).map((row) => row.owner_id)).toEqual([owner]);
      // Clerk answers 404 for the removed sign-in, so it would finish.
      await expect(finish()).rejects.toThrow(
        "Fitness is still removing this account's photos.",
      );
      expect(await receipt()).toBe(true);

      memory.failing.remove = false;
      await endWindows();
      expect(await removeOwnerPhotoObjects(owner)).toBe(true);
      await finish();
      expect(await receipt()).toBe(false);
    } finally {
      await legacy.end();
      await sql`DELETE FROM fitness_pending_photo_deletions`;
      await sql`DELETE FROM fitness_pending_clerk_deletions`;
      await sql`DELETE FROM fitness_account_deletion_receipts`;
      await sql.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    }
  });

  test("the bucket is recorded only with the first photo stored in it", async () => {
    // Cleanup with nothing due records nothing.
    setPhotoObjectsForTests(memoryPhotoObjects("memory:wrong").store);
    expect(await removeDuePhotoObjects()).toBe(0);
    expect(await recorded()).toEqual([]);
    // A bucket that allows reads but refuses writes isn't recorded.
    const readOnly = memoryPhotoObjects("memory:read-only");
    readOnly.failing.put = true;
    setPhotoObjectsForTests(readOnly.store);
    expect((await upload(crypto.randomUUID())).status).toBe(503);
    expect(await recorded()).toEqual([]);
    // Nor by a move whose photo is gone, or by cleanup.
    expect(
      await movePhotoToBucket(readOnly.store, owner, crypto.randomUUID()),
    ).toBe(false);
    await endWindows();
    expect(await removeDuePhotoObjects()).toBe(1);
    expect(await queued()).toEqual([]);
    expect(await recorded()).toEqual([]);
    // Once the settings are corrected, the first stored photo records it.
    setPhotoObjectsForTests(memory.store);
    expect((await upload(crypto.randomUUID())).status).toBe(200);
    expect(await recorded()).toEqual(["memory:test"]);
  });

  test("an object written before the bucket settings change stays queued until Fitness can remove it from that bucket", async () => {
    const a = memoryPhotoObjects("memory:a");
    // The write lands, then times out before Fitness hears back.
    const timedOut: PhotoObjects = {
      ...a.store,
      async put(...write) {
        await a.store.put(...write);
        throw new Error("Photo storage PUT timed out.");
      },
    };
    setPhotoObjectsForTests(timedOut);
    expect((await upload(crypto.randomUUID())).status).toBe(503);
    expect(a.objects.size).toBe(1);
    expect(await recorded()).toEqual([]);
    // Bucket B can't remove what bucket A holds, so the entry stays and
    // account deletion stays pending.
    const b = memoryPhotoObjects("memory:b");
    setPhotoObjectsForTests(b.store);
    await endWindows();
    expect(await removeDuePhotoObjects()).toBe(0);
    expect(await removeOwnerPhotoObjects(owner)).toBe(false);
    expect((await queued()).length).toBe(1);
    expect(a.objects.size).toBe(1);
    setPhotoObjectsForTests(a.store);
    expect(await removeOwnerPhotoObjects(owner)).toBe(true);
    expect(a.objects.size).toBe(0);
  });

  test("an upload that loses the first bucket recording to another bucket removes its object from its own", async () => {
    const a = memoryPhotoObjects("memory:a");
    a.hooks.beforePut = async () => {
      a.hooks.beforePut = undefined;
      // Another deployment saves the first photo, in bucket B.
      await database()`INSERT INTO fitness_photo_bucket(location) VALUES('memory:b')`;
    };
    setPhotoObjectsForTests(a.store);
    expect((await upload(crypto.randomUUID())).status).toBe(503);
    expect(await recorded()).toEqual(["memory:b"]);
    expect(a.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
  });

  test("a move records the bucket with the first photo it stores", async () => {
    await legacyPhoto(owner);
    expect(await movePhotos()).toEqual({ moved: 1, failed: 0 });
    expect(await recorded()).toEqual(["memory:test"]);
  });

  test("reads and exports refuse a bucket other than the recorded one, and serve photos saved in Postgres", async () => {
    const id = crypto.randomUUID();
    await upload(id);
    const legacy = await legacyPhoto(owner);
    const key = (await rows()).find((row) => row.id === id)?.object_key ?? "";
    // The other bucket holds something under the same key.
    const elsewhere = memoryPhotoObjects("memory:elsewhere");
    elsewhere.objects.set(key, { bytes: png, type: "image/png" });
    setPhotoObjectsForTests(elsewhere.store);
    const refused = await read(id);
    expect(refused.status).toBe(503);
    expect(await refused.text()).toBe(photosUnavailableMessage);
    expect((await read(legacy)).status).toBe(200);
    expect((await api.handleExport(request("/api/app/export"))).status).toBe(
      503,
    );
    // Without photos in the bucket, the export goes ahead.
    await database()`DELETE FROM fitness_photos WHERE id=${id}`;
    expect((await api.handleExport(request("/api/app/export"))).status).toBe(
      200,
    );
  });

  test("a runtime role with exactly the documented grants passes /api/contract and uploads, reads, exports and removes photos", async () => {
    const admin = database();
    const runtime = await runtimeRole();
    const secret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-photo-cron-secret";
    try {
      setDatabaseForTests(runtime.sql);
      expect((await handleContractStatus()).status).toBe(200);
      const kept = crypto.randomUUID();
      const removed = crypto.randomUUID();
      expect(await (await upload(kept)).json()).toEqual({ saved: true });
      expect(await (await upload(removed)).json()).toEqual({ saved: true });
      expect((await read(kept)).status).toBe(200);
      expect((await api.handleExport(request("/api/app/export"))).status).toBe(
        200,
      );
      // A removal storage refuses stays queued for the cron.
      memory.failing.remove = true;
      expect(await (await remove(removed)).json()).toEqual({ deleted: true });
      expect(memory.objects.size).toBe(2);
      memory.failing.remove = false;
      await admin`UPDATE fitness_pending_photo_deletions SET retry_at = now()`;
      const cron = await handleDeletionCron(
        new Request("http://localhost", {
          headers: { authorization: "Bearer test-photo-cron-secret" },
        }),
      );
      expect(cron.status).toBe(200);
      expect(memory.objects.size).toBe(1);
    } finally {
      setDatabaseForTests(admin);
      if (secret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = secret;
      await runtime.end();
    }
    expect(await queued()).toEqual([]);
    expect((await rows()).map((row) => row.id)).toHaveLength(1);
  });

  test("a runtime role can't call Fitness's trigger functions or attach them to a table of its own, and they still fire for it", async () => {
    const admin = database();
    const runtime = await runtimeRole();
    const own = "fitness_own_" + crypto.randomUUID().replaceAll("-", "");
    try {
      // Applying the schema again keeps the functions private.
      await applySchema(admin);
      await admin.unsafe(`CREATE SCHEMA ${own} AUTHORIZATION ${runtime.role}`);
      await runtime.sql.unsafe(
        `CREATE TABLE ${own}.photos(owner_id text, object_key text)`,
      );
      for (const name of [
        "fitness_queue_photo_object",
        "fitness_require_photo_cleanup",
        "fitness_keep_clerk_deletion",
        "fitness_require_contract",
      ]) {
        const fn = `${isolated.schema}.${name}()`;
        const denied = new RegExp(
          `^permission denied for function (${isolated.schema}\\.)?${name}$`,
        );
        await expect(runtime.sql.unsafe(`SELECT ${fn}`)).rejects.toThrow(
          denied,
        );
        await expect(
          runtime.sql.unsafe(
            `CREATE TRIGGER ${name} AFTER DELETE ON ${own}.photos FOR EACH ROW EXECUTE FUNCTION ${fn}`,
          ),
        ).rejects.toThrow(denied);
      }
      // The records write guard still checks its writes.
      await runtime.sql`DELETE FROM fitness_records WHERE false`;
      await expect(
        runtime.sql.begin(async (tx) => {
          await tx`SELECT set_config('fitness.contract', '1', true)`;
          await tx`DELETE FROM fitness_records WHERE false`;
        }),
      ).rejects.toMatchObject({ code: "FC001" });
      await upload(crypto.randomUUID());
      await admin`INSERT INTO fitness_pending_clerk_deletions(owner_id) VALUES(${owner})`;
      await runtime.sql`DELETE FROM fitness_photos WHERE owner_id=${owner}`;
      expect((await queued()).length).toBe(1);
      await expect(
        runtime.sql`DELETE FROM fitness_pending_clerk_deletions WHERE owner_id=${owner}`,
      ).rejects.toThrow("Fitness is still removing this account's photos.");
      await expect(
        runtime.sql`DELETE FROM fitness_accounts WHERE owner_id=${owner}`,
      ).rejects.toThrow(
        "Fitness has been updated. Reload this page, then delete your account again.",
      );
    } finally {
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${own} CASCADE`);
      await admin`DELETE FROM fitness_pending_photo_deletions`;
      await admin`DELETE FROM fitness_pending_clerk_deletions`;
      await runtime.end();
    }
  });

  test("an export started before a photo is removed holds the photos that remain", async () => {
    const removed = crypto.randomUUID();
    const kept = crypto.randomUUID();
    await upload(removed, "Rack");
    await upload(kept, "Bench");
    memory.hooks.beforeGet = async () => {
      memory.hooks.beforeGet = undefined;
      // The photo goes while the export reads the bucket.
      expect(await (await remove(removed)).json()).toEqual({ deleted: true });
    };
    const response = await api.handleExport(request("/api/app/export"));
    expect(response.status).toBe(200);
    const exported = (await response.json()) as {
      photos: { id: string; base64: string }[];
    };
    expect(exported.photos).toEqual([
      expect.objectContaining({ id: kept, base64: pngBase64 }),
    ]);
  });

  test("the move leaves a photo replaced under the same ID while it ran", async () => {
    const id = await legacyPhoto(owner, "Bench");
    const replacement = Buffer.concat([png, Buffer.from([1])]);
    memory.hooks.beforePut = async () => {
      memory.hooks.beforePut = undefined;
      // An earlier release removes the photo and saves another with its ID.
      await database()`DELETE FROM fitness_photos WHERE owner_id=${owner} AND id=${id}`;
      await database()`INSERT INTO fitness_photos(owner_id,id,name,content_type,bytes) VALUES(${owner},${id},'Bench','image/png',${replacement})`;
    };
    expect(await movePhotoToBucket(memory.store, owner, id)).toBe(false);
    const [row] = await rows();
    expect(row?.object_key).toBeNull();
    expect(Buffer.from(row?.bytes ?? [])).toEqual(replacement);
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
    // The next run moves the replacement's own bytes.
    expect(await movePhotos()).toEqual({ moved: 1, failed: 0 });
    const [moved] = await rows();
    expect(moved?.bytes).toBeNull();
    expect(
      Buffer.from(memory.objects.get(moved?.object_key ?? "")?.bytes ?? []),
    ).toEqual(replacement);
  });

  test("uploads, moves and cleanup refuse a bucket other than the one the database records", async () => {
    const id = crypto.randomUUID();
    await upload(id);
    const legacy = await legacyPhoto(owner);
    const elsewhere = memoryPhotoObjects("memory:elsewhere");
    setPhotoObjectsForTests(elsewhere.store);
    const refused = await upload(crypto.randomUUID());
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({
      error: photosUnavailableMessage,
    });
    expect(await movePhotos()).toEqual({ moved: 0, failed: 1 });
    expect(
      (await rows()).find((row) => row.id === legacy)?.bytes,
    ).not.toBeNull();
    expect(await (await remove(id)).json()).toEqual({ deleted: true });
    // Cleanup leaves the object queued for the bucket that holds it.
    expect(await removeDuePhotoObjects()).toBe(0);
    expect(await removeOwnerPhotoObjects(owner)).toBe(false);
    expect(memory.objects.size).toBe(1);
    expect(elsewhere.objects.size).toBe(0);
    setPhotoObjectsForTests(memory.store);
    expect(await removeOwnerPhotoObjects(owner)).toBe(true);
    expect(memory.objects.size).toBe(0);
  });

  test("cleanup leaves an upload still writing its object alone, and never removes a saved photo's object", async () => {
    let cleaned = -1;
    memory.hooks.beforePut = async () => {
      memory.hooks.beforePut = undefined;
      await endWindows();
      await database()`UPDATE fitness_pending_photo_deletions SET retry_at = now() + interval '1 minute'`;
      cleaned = await removeDuePhotoObjects();
    };
    expect((await upload(crypto.randomUUID())).status).toBe(200);
    expect(cleaned).toBe(0);
    const [row] = await rows();
    // An entry naming a saved photo's object never removes it.
    await database()`INSERT INTO fitness_pending_photo_deletions(object_key, owner_id, location) VALUES(${row?.object_key ?? ""}, ${owner}, 'memory:test')`;
    expect(await removeDuePhotoObjects()).toBe(0);
    expect(memory.objects.size).toBe(1);
  });

  test("any statement that removes a photo's row queues its object", async () => {
    await upload(crypto.randomUUID());
    await upload(crypto.randomUUID());
    await legacyPhoto(owner);
    // As the provider checks' cleanup does.
    await database()`DELETE FROM fitness_photos WHERE owner_id=${owner}`;
    expect((await queued()).length).toBe(2);
    expect(await removeDuePhotoObjects()).toBe(2);
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
  });

  test("a removed photo's object is queued when the bucket can't remove it, and the daily cleanup removes it", async () => {
    const id = crypto.randomUUID();
    await upload(id);
    memory.failing.remove = true;
    expect(await (await remove(id)).json()).toEqual({ deleted: true });
    expect(await rows()).toEqual([]);
    expect(memory.objects.size).toBe(1);
    expect((await queued()).length).toBe(1);
    // A failed attempt waits 15 minutes before the next.
    memory.failing.remove = false;
    expect(await removeDuePhotoObjects()).toBe(0);
    await database()`UPDATE fitness_pending_photo_deletions SET retry_at = now()`;
    const previous = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-photo-cron-secret";
    try {
      const { handleDeletionCron } =
        await import("../src/server/account-deletion");
      const cron = await handleDeletionCron(
        new Request("http://localhost", {
          headers: { authorization: "Bearer test-photo-cron-secret" },
        }),
      );
      expect(await cron.json()).toEqual({ completed: 0 });
    } finally {
      if (previous === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previous;
    }
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
  });

  test("reads and exports photos saved before the bucket from their bytes", async () => {
    const legacy = await legacyPhoto(owner, "Bench");
    await upload(crypto.randomUUID(), "Rack");
    const response = await read(legacy);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    const exported = (await (
      await api.handleExport(request("/api/app/export"))
    ).json()) as { photos: { name: string; type: string; base64: string }[] };
    expect(exported.photos).toEqual([
      expect.objectContaining({
        name: "Bench",
        type: "image/png",
        base64: pngBase64,
      }),
      expect.objectContaining({
        name: "Rack",
        type: "image/png",
        base64: pngBase64,
      }),
    ]);
    expect(await (await remove(legacy)).json()).toEqual({ deleted: true });
    expect(await queued()).toEqual([]);
  });

  test("without photo storage, uploads and stored photos are unavailable and everything else works", async () => {
    const stored = crypto.randomUUID();
    await upload(stored, "Rack");
    const legacy = await legacyPhoto(owner, "Bench");
    setPhotoObjectsForTests(null);

    const refused = await upload(crypto.randomUUID());
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({
      error: photosUnavailableMessage,
      code: "server_error",
    });
    expect((await list()).map((photo) => photo.name)).toEqual([
      "Rack",
      "Bench",
    ]);
    const unavailable = await read(stored);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("cache-control")).toBe("no-store");
    expect(await unavailable.text()).toBe(photosUnavailableMessage);
    expect((await read(legacy)).status).toBe(200);

    const exportRefused = await api.handleExport(request("/api/app/export"));
    expect(exportRefused.status).toBe(503);
    expect(await exportRefused.json()).toMatchObject({
      error: photosUnavailableMessage,
    });
    const { browserExport } = await import("../src/server/export");
    const page = await browserExport(owner);
    expect(page.status).toBe(503);
    expect(await page.text()).toBe(photosUnavailableMessage);

    // Removing works, and the object waits for storage to return.
    expect(await (await remove(stored)).json()).toEqual({ deleted: true });
    expect((await queued()).length).toBe(1);
    expect(await removeDuePhotoObjects()).toBe(0);
    const exported = (await (
      await api.handleExport(request("/api/app/export"))
    ).json()) as { photos: { name: string }[] };
    expect(exported.photos.map((photo) => photo.name)).toEqual(["Bench"]);
    const status = await (
      await import("../src/server/contract")
    ).handleContractStatus();
    expect(status.status).toBe(200);

    setPhotoObjectsForTests(memory.store);
    expect(await removeDuePhotoObjects()).toBe(1);
    expect(memory.objects.size).toBe(0);
  });

  test("a stored photo whose object is missing reads as not found", async () => {
    const id = crypto.randomUUID();
    await upload(id);
    memory.objects.clear();
    expect((await read(id)).status).toBe(404);
    // The export refuses before it starts rather than stopping part way.
    const exported = await api.handleExport(request("/api/app/export"));
    expect(exported.status).toBe(503);
    expect(await exported.json()).toMatchObject({
      error: photosUnavailableMessage,
    });
    memory.failing.get = true;
    const failed = await read(id);
    expect(failed.status).toBe(503);
    expect(await failed.text()).toBe(photosUnavailableMessage);
  });

  test("an export holds photos removed while it downloads", async () => {
    const id = crypto.randomUUID();
    await upload(id, "Rack");
    const response = await api.handleExport(request("/api/app/export"));
    expect(response.status).toBe(200);
    expect(await (await remove(id)).json()).toEqual({ deleted: true });
    expect(memory.objects.size).toBe(0);
    const exported = (await response.json()) as {
      photos: { id: string; base64: string }[];
    };
    expect(exported.photos).toEqual([
      expect.objectContaining({ id, base64: pngBase64 }),
    ]);
  });

  test("earlier deployments keep saving and reading photos after the migration", async () => {
    const sql = database();
    const id = crypto.randomUUID();
    await sql`INSERT INTO fitness_accounts(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
    // The statements deployments before the photo bucket run.
    await sql`INSERT INTO fitness_photos(owner_id,id,name,content_type,bytes) VALUES(${owner},${id},'Rack','image/png',${png})`;
    const [row] =
      await sql`SELECT content_type,bytes FROM fitness_photos WHERE owner_id=${owner} AND id=${id}`;
    expect(Buffer.from(row?.bytes as Uint8Array)).toEqual(png);
    // A row holds its bytes or an object key, never both or neither.
    await expect(
      sql`INSERT INTO fitness_photos(owner_id,id,name,content_type) VALUES(${owner},${crypto.randomUUID()},'Empty','image/png')`,
    ).rejects.toThrow("fitness_photos_one_source");
    await expect(
      sql`INSERT INTO fitness_photos(owner_id,id,name,content_type,bytes,object_key) VALUES(${owner},${crypto.randomUUID()},'Both','image/png',${png},'photos/synthetic')`,
    ).rejects.toThrow("fitness_photos_one_source");
    // Applying schema.sql again changes nothing.
    await applySchema(sql);
    expect((await rows()).length).toBe(1);
  });

  test("the move script copies photos to the bucket, checks them and clears their bytes, and can run again", async () => {
    const mine = await legacyPhoto(owner, "Bench");
    const theirs = await legacyPhoto(other, "Rower");
    const already = crypto.randomUUID();
    await upload(already, "Rack");
    memory.failing.put = true;
    expect(await movePhotos()).toEqual({ moved: 0, failed: 2 });
    expect((await rows()).filter((row) => row.bytes).length).toBe(1);
    // The failed writes stay queued until their windows end.
    expect((await queued()).length).toBe(2);
    memory.failing.put = false;
    await endWindows();
    expect(await removeDuePhotoObjects()).toBe(2);

    expect(await movePhotos()).toEqual({ moved: 2, failed: 0 });
    for (const who of [owner, other])
      for (const row of await rows(who)) {
        expect(row.bytes).toBeNull();
        expect(
          Buffer.from(memory.objects.get(row.object_key ?? "")?.bytes ?? []),
        ).toEqual(png);
      }
    expect(memory.objects.size).toBe(3);
    expect(await queued()).toEqual([]);
    expect(await movePhotos()).toEqual({ moved: 0, failed: 0 });
    expect(Buffer.from(await (await read(mine)).arrayBuffer())).toEqual(png);
    expect((await rows(other)).map((row) => row.id)).toEqual([theirs]);
  });

  test("the move script discards a copy that doesn't match", async () => {
    await legacyPhoto(owner, "Bench");
    const put = memory.store.put;
    memory.store.put = (key, _bytes, type, reservedAt) =>
      put(key, new Uint8Array([1, 2, 3]), type, reservedAt);
    try {
      expect(await movePhotos()).toEqual({ moved: 0, failed: 1 });
    } finally {
      memory.store.put = put;
    }
    expect((await rows())[0]?.bytes).not.toBeNull();
    expect(memory.objects.size).toBe(0);
    expect(await queued()).toEqual([]);
  });
});
