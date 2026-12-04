import { applySchema } from "./apply-schema";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import postgres from "postgres";
import { appContract } from "@bent/fitness-contracts";
import { isolatedSchema } from "./isolated-schema";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
// This suite changes the stored contract, so it runs in a schema of its own.
const isolated = isolatedSchema("fitness_contract", { database: true });
const { Pool, database, setDatabaseForTests } =
  await import("../src/server/db");
const {
  ContractAhead,
  ContractUnavailable,
  ReaderOutdated,
  handleContractStatus,
  minimumAppContract,
} = await import("../src/server/contract");
const {
  StoreRuleError,
  changeHealth,
  claimSequence,
  loadRecords,
  loadServed,
  saveRecord,
} = await import("../src/server/store");
const { browserExport, exportResponse } = await import("../src/server/export");
const { pageOutdatedMessage } = await import("../src/page-outdated");
const {
  lockBusy,
  nextSteps,
  raiseStored,
  requireCurrentReleaseMain,
  runRaise,
} = await import("../scripts/contract-raise");
const { contractGuardState, guardedTables } =
  await import("../src/server/tables");
const { defaultSettings, settingsId } =
  await import("@bent/fitness-contracts/domain");
const {
  forgetContractForTests,
  rewriteContractForTests,
  storeContractForTests,
} = await import("./stored-contract");
const { github, run, sha } = await import("./raise-fakes");
// Fitness from before records contract 5, as main had it: its own store,
// database pool and schema.
const earlier = await import("./fixtures/contract-4/store");
const earlierDatabase = await import("./fixtures/contract-4/db");
const earlierSchema = new URL(
  "./fixtures/contract-4/schema.sql",
  import.meta.url,
);
// schema.sql from main at 455732b4, which names the records tables
// <name>_c<contract> from contract 5.
const renamingSchema = new URL(
  "./fixtures/main-455732b4/schema.sql",
  import.meta.url,
);
const { migrate, migrateProduction } = await import("../scripts/migrate");
/** The write guard's refusal of code that declares contract 4, or none. */
const guarded = /Fitness stores records contract 5, and this code declares 4/;

const owner = "integration:" + crypto.randomUUID();
const timezone = "Australia/Brisbane";

beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  earlierDatabase.setDatabaseForTests(isolated.pool());
  await applySchema(database());
});
afterAll(async () => {
  if (!configured) return;
  earlierDatabase.resetDatabaseForTests();
  await isolated.drop();
});
beforeEach(async () => {
  if (!configured) return;
  const sql = database();
  await resetStoredContract();
  await sql`DELETE FROM fitness_plan_proposals WHERE owner_id=${owner}`;
  await sql`DELETE FROM fitness_operations WHERE owner_id=${owner}`;
  await sql`DELETE FROM fitness_records WHERE owner_id=${owner}`;
});

async function resetStoredContract() {
  await database().unsafe(
    "CREATE OR REPLACE FUNCTION fitness_contract_floor() RETURNS integer LANGUAGE sql IMMUTABLE RETURN 1",
  );
  await storeContractForTests(4);
}

/** Settings whose routine uses a barbell back squat, which contract 5 added. */
function withSquat() {
  const settings = defaultSettings("2026-11-01", timezone);
  const [routine, ...rest] = settings.routines;
  if (!routine) throw new Error("Missing routine");
  return {
    ...settings,
    routines: [
      {
        ...routine,
        exercises: [
          {
            id: "barbell-back-squat",
            name: "Barbell back squat",
            sets: 3,
            min: 6,
            max: 10,
            mode: "reps" as const,
            side: false,
            rest: 180,
          },
        ],
      },
      ...rest,
    ],
  };
}
const change = (revision: number, data = withSquat()) => ({
  operationId: crypto.randomUUID(),
  id: settingsId,
  revision,
  data,
});
/** Resolves once `promise` settles, or reports that it is still waiting. */
const settled = (promise: Promise<unknown>, ms = 300) =>
  Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), ms)),
  ]);

/** Resolves the first promise when called, and holds the second until released. */
function gate() {
  let reached = () => {};
  let release = () => {};
  const at = new Promise<void>((resolve) => (reached = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  return { at, held, reached, release };
}

test.skipIf(!configured)(
  "each deployment serves the stored contract from the lowest it handles",
  async () => {
    expect(await minimumAppContract()).toBe(4);
    await storeContractForTests(1);
    expect(await minimumAppContract()).toBe(4);
    await storeContractForTests(5);
    expect(await minimumAppContract()).toBe(5);
    const reply = await handleContractStatus();
    expect(reply.headers.get("cache-control")).toBe("no-store");
    // It names the database it reads.
    expect(await reply.json()).toEqual({
      highest: appContract,
      minimum: 5,
      deployment: null,
      database: await databaseId(),
      nonce: null,
      schema: suiteSchema(),
    });
    expect(await databaseId()).toMatch(/^[0-9a-f-]{36}$/);
  },
);

test.skipIf(!configured)(
  "a deployment refuses records when Fitness stores a newer contract than it understands",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await storeContractForTests(10);
    await expect(minimumAppContract()).rejects.toThrow(ContractAhead);
    // Pages and builds of every contract are asked to reload or update.
    for (const reader of [4, 5, 6])
      await expect(loadServed(owner, reader)).rejects.toThrow(ReaderOutdated);
    await expect(
      saveRecord(owner, change(1, defaultSettings("2026-11-01", timezone)), 5),
    ).rejects.toThrow(ContractAhead);
    // Work without a reader, such as an assistant's, is refused too.
    await expect(loadRecords(owner)).rejects.toThrow(ContractAhead);
    await expect(
      saveRecord(owner, change(1, defaultSettings("2026-11-01", timezone))),
    ).rejects.toThrow(ContractAhead);
    const reply = await handleContractStatus();
    expect(reply.status).toBe(503);
    expect(await reply.json()).toEqual({
      error:
        "This deployment doesn't understand the records contract Fitness stores.",
    });
  },
);

test.skipIf(!configured)(
  "a database without the stored contract serves nothing",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await forgetContractForTests();
    await expect(minimumAppContract()).rejects.toThrow(ContractUnavailable);
    await expect(loadServed(owner, 5)).rejects.toThrow(ContractUnavailable);
    await expect(loadRecords(owner)).rejects.toThrow(ContractUnavailable);
    await expect(
      saveRecord(owner, change(1, defaultSettings("2026-11-01", timezone)), 5),
    ).rejects.toThrow(ContractUnavailable);
    const reply = await handleContractStatus();
    expect(reply.status).toBe(503);
    expect(await reply.json()).toEqual({
      error: "Fitness can't read its records contract. Try again shortly.",
    });
  },
);

test.skipIf(!configured)(
  "before schema.sql adds the database's identity, loads and saves work and only /api/contract refuses",
  async () => {
    await database()`ALTER TABLE fitness_records_contract DROP COLUMN database_id`;
    try {
      await saveRecord(
        owner,
        change(0, defaultSettings("2026-11-01", timezone)),
      );
      expect((await loadRecords(owner)).map((r) => r.id)).toEqual([settingsId]);
      expect((await handleContractStatus()).status).toBe(503);
    } finally {
      await applySchema(database());
    }
    expect((await handleContractStatus()).status).toBe(200);
  },
);

test.skipIf(!configured)(
  "/api/contract requires the Health sample session tag migration before release",
  async () => {
    await database()`ALTER TABLE fitness_health_samples DROP COLUMN plan_session_id`;
    try {
      expect((await handleContractStatus()).status).toBe(503);
    } finally {
      await applySchema(database());
    }
    expect((await handleContractStatus()).status).toBe(200);
  },
);

test.skipIf(!configured)(
  "/api/contract requires the receipt indexes before release",
  async () => {
    for (const index of [
      "fitness_operations_records",
      "fitness_operations_results",
      "fitness_operations_undo",
      "fitness_operations_undo_markers",
    ]) {
      await database().unsafe(`DROP INDEX ${index}`);
      try {
        expect((await handleContractStatus()).status).toBe(503);
      } finally {
        await applySchema(database());
      }
      expect((await handleContractStatus()).status).toBe(200);
    }
  },
);

test.skipIf(!configured)(
  "/api/contract requires the proposal details migration before release",
  async () => {
    const sql = database();
    await sql`ALTER TABLE fitness_plan_proposals RENAME COLUMN plan_details TO old_details_column`;
    try {
      expect((await handleContractStatus()).status).toBe(503);
    } finally {
      await sql`ALTER TABLE fitness_plan_proposals RENAME COLUMN old_details_column TO plan_details`;
    }
    expect((await handleContractStatus()).status).toBe(200);
  },
);

test.skipIf(!configured)(
  "/api/contract requires the demand and MCP connection migrations before release",
  async () => {
    const sql = database();
    await sql`ALTER TABLE fitness_plan_proposals RENAME COLUMN custom_exercise_movements TO old_movement_column`;
    try {
      expect((await handleContractStatus()).status).toBe(503);
    } finally {
      await sql`ALTER TABLE fitness_plan_proposals RENAME COLUMN old_movement_column TO custom_exercise_movements`;
    }
    await sql`ALTER TABLE fitness_custom_exercise_demand DISABLE TRIGGER fitness_custom_exercise_demand_movement`;
    try {
      expect((await handleContractStatus()).status).toBe(503);
    } finally {
      await sql`ALTER TABLE fitness_custom_exercise_demand ENABLE ALWAYS TRIGGER fitness_custom_exercise_demand_movement`;
    }
    await sql`ALTER TABLE fitness_records RENAME COLUMN mcp_connection TO old_connection_column`;
    try {
      expect((await handleContractStatus()).status).toBe(503);
    } finally {
      await sql`ALTER TABLE fitness_records RENAME COLUMN old_connection_column TO mcp_connection`;
    }
    expect((await handleContractStatus()).status).toBe(200);
  },
);

test.skipIf(!configured)(
  "/api/contract answers only for a role that can load and save",
  async () => {
    // A schema and role of their own, so the suite's tables keep their grants.
    const suffix = crypto.randomUUID().replaceAll("-", "");
    const schema = "fitness_grants_" + suffix;
    const role = "fitness_grants_" + suffix;
    const connect = (user?: string) => {
      const target = new URL(isolated.databaseUrl);
      if (user) {
        target.username = user;
        target.password = "synthetic";
      }
      return postgres(target.href, {
        max: 2,
        prepare: false,
        onnotice: () => undefined,
        connection: { search_path: schema },
      });
    };
    const admin = connect();
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    await admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'synthetic'`);
    const limited = connect(role);
    const reply = async () => {
      const response = await handleContractStatus();
      return {
        status: response.status,
        body: (await response.json()) as unknown,
      };
    };
    const refused = {
      status: 503,
      body: {
        error: "Fitness can't read its records contract. Try again shortly.",
      },
    };
    try {
      await applySchema(admin);
      await admin.unsafe(
        `GRANT USAGE ON SCHEMA ${schema} TO ${role}; GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${role}`,
      );
      setDatabaseForTests(limited);
      // Reading alone isn't enough: every load reads the stored contract
      // FOR SHARE, which needs UPDATE on one of its columns.
      expect(await reply()).toEqual(refused);
      await expect(loadRecords(owner)).rejects.toThrow(/permission denied/);
      await admin.unsafe(
        `GRANT UPDATE (singleton) ON fitness_records_contract TO ${role}`,
      );
      expect(await reply()).toEqual(refused);
      await admin.unsafe(
        `GRANT INSERT, UPDATE ON fitness_accounts TO ${role}; GRANT INSERT, UPDATE, DELETE ON fitness_records, fitness_operations, fitness_plan_proposals TO ${role}`,
      );
      expect(await reply()).toEqual(refused);
      await admin.unsafe(
        `GRANT INSERT, UPDATE ON fitness_illustration_reports TO ${role}`,
      );
      await admin.unsafe(`REVOKE SELECT ON fitness_photos FROM ${role}`);
      expect(await reply()).toEqual(refused);
      await admin.unsafe(`GRANT SELECT ON fitness_photos TO ${role}`);
      // Apple Health imports write their samples with the records.
      expect(await reply()).toEqual(refused);
      await admin.unsafe(
        `GRANT INSERT, UPDATE ON fitness_health_samples TO ${role}`,
      );
      // Removing photos and erasing accounts queue photo objects.
      expect(await reply()).toEqual(refused);
      await admin.unsafe(
        `GRANT INSERT, UPDATE, DELETE ON fitness_pending_photo_deletions TO ${role}`,
      );
      expect(await reply()).toEqual(refused);
      await admin.unsafe(`GRANT INSERT ON fitness_photo_bucket TO ${role}`);
      // Uploads add photo rows, and removing a photo deletes its row.
      expect(await reply()).toEqual(refused);
      await admin.unsafe(`GRANT INSERT, DELETE ON fitness_photos TO ${role}`);
      expect(await reply()).toMatchObject({
        status: 200,
        body: { highest: appContract, minimum: 4 },
      });
      // The role can lock the stored contract but can't change it.
      await expect(
        limited`UPDATE fitness_records_contract SET contract = contract + 1`,
      ).rejects.toThrow(/permission denied/);
      // A role /api/contract accepts can load and save.
      expect(
        (
          await saveRecord(
            owner,
            change(0, defaultSettings("2026-11-01", timezone)),
          )
        ).status,
      ).toBe("saved");
      expect((await loadRecords(owner)).map((r) => r.id)).toEqual([settingsId]);
    } finally {
      setDatabaseForTests(isolated.pool());
      await limited.end();
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
      await admin.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
      await admin.end();
    }
  },
);

test.skipIf(!configured)(
  "saves that need contract 5 are refused until it is raised, then accepted",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    // A deployment of this release behaves like the last one until the
    // stored contract says 5.
    expect(await loadServed(owner, 4)).toMatchObject({ contract: 4 });
    await expect(saveRecord(owner, change(1), 5)).rejects.toThrow(
      new StoreRuleError(
        "This change uses fields the bent Fitness app can't read yet. Remove them and try again.",
      ),
    );
    const raised = await raiseStored(new Pool(database()), 5, 15);
    expect(raised).toEqual({ before: 4, after: 5 });
    // The reply names the contract its records belong to.
    expect(await saveRecord(owner, change(1), 5)).toMatchObject({
      status: "saved",
      contract: 5,
    });
    // Contract 4 pages and builds are asked to update.
    await expect(loadServed(owner, 4)).rejects.toThrow(ReaderOutdated);
    await expect(saveRecord(owner, change(2), 4)).rejects.toThrow(
      ReaderOutdated,
    );
    const served = await loadServed(owner, 5);
    expect(served.contract).toBe(5);
    expect(served.records.find((r) => r.id === settingsId)?.revision).toBe(2);
  },
);

test.skipIf(!configured)(
  "a raise waits for loads that read the contract before it and for writes in flight, and loads after it read the new contract",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let read = () => {};
    const reading = new Promise<void>((resolve) => (read = resolve));
    // A load that has checked the contract and not yet committed.
    const load = new Pool(database()).transaction(async (sql) => {
      const contract = await minimumAppContract(sql);
      read();
      await held;
      return contract;
    });
    await reading;
    const raise = raiseStored(new Pool(database()), 5, 15);
    expect(await settled(raise)).toBe(false);
    release();
    expect(await load).toBe(4);
    expect(await raise).toEqual({ before: 4, after: 5 });

    // Earlier code mid-save has written the records table. The raise
    // doesn't wait holding the contract's lock: it rolls back and tries
    // again, so this code's loads carry on meanwhile, and read the new
    // contract after.
    await resetStoredContract();
    const older = gate();
    const query = database().begin(async (sql) => {
      await sql`UPDATE fitness_records SET updated_at = updated_at WHERE owner_id = ${owner}`;
      older.reached();
      await older.held;
    });
    await older.at;
    const raising = raiseStored(new Pool(database()), 5, 15);
    expect(await settled(raising)).toBe(false);
    expect(await loadServed(owner, 5)).toMatchObject({ contract: 4 });
    older.release();
    await query;
    expect(await raising).toEqual({ before: 4, after: 5 });
    const served = await loadServed(owner, 5);
    expect(served.contract).toBe(5);
    expect(served.records.map((r) => r.id)).toEqual([settingsId]);
  },
);

test.skipIf(!configured)(
  "earlier code's saves in flight either finish before a raise or are refused after it, without a deadlock",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const sql = database();
    const missing = crypto.randomUUID();
    // Main's save locks the account, reads its receipts and records, and
    // writes its record. The raise waits for that write to commit.
    const saving = gate();
    const save = sql.begin(async (tx) => {
      await tx`INSERT INTO fitness_accounts(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
      await tx`SELECT owner_id FROM fitness_accounts WHERE owner_id=${owner} FOR UPDATE`;
      await tx`SELECT fingerprint, result FROM fitness_operations WHERE owner_id=${owner} AND id=${missing}`;
      await tx`UPDATE fitness_records SET revision=revision+1 WHERE owner_id=${owner} AND id=${settingsId}`;
      saving.reached();
      await saving.held;
      return "saved";
    });
    await saving.at;
    const first = raiseStored(new Pool(sql), 5, 15);
    expect(await settled(first, 500)).toBe(false);
    saving.release();
    expect(await save).toBe("saved");
    expect(await first).toEqual({ before: 4, after: 5 });

    // A save that read before the raise and writes after it is refused,
    // and commits nothing.
    await resetStoredContract();
    const reading = gate();
    const late = sql.begin(async (tx) => {
      await tx`SELECT owner_id FROM fitness_accounts WHERE owner_id=${owner} FOR UPDATE`;
      await tx`SELECT revision FROM fitness_records WHERE owner_id=${owner} AND id=${settingsId}`;
      reading.reached();
      await reading.held;
      await tx`UPDATE fitness_records SET revision=revision+1 WHERE owner_id=${owner} AND id=${settingsId}`;
    });
    await reading.at;
    const revision = await settingsRevision();
    expect(await raiseStored(new Pool(sql), 5, 15)).toEqual({
      before: 4,
      after: 5,
    });
    reading.release();
    await expect(late).rejects.toThrow(guarded);
    expect(await settingsRevision()).toBe(revision);

    // While a write stays in flight, the raise gives up and changes nothing.
    await resetStoredContract();
    const busy = gate();
    const holding = sql.begin(async (tx) => {
      await tx`DELETE FROM fitness_plan_proposals WHERE owner_id=${missing}`;
      busy.reached();
      await busy.held;
    });
    await busy.at;
    const pauses: number[] = [];
    await expect(
      raiseStored(new Pool(sql), 5, 15, {
        attempts: 3,
        wait: async (ms) => void pauses.push(ms),
      }),
    ).rejects.toThrow(
      "The stored contract or the records tables stayed in use through 3 attempts. The stored contract is unchanged.",
    );
    expect(pauses).toHaveLength(2);
    busy.release();
    await holding;
    expect(await minimumAppContract()).toBe(4);
  },
);

test.skipIf(!configured)(
  "a raise doesn't wait on a load holding the stored contract, and tries again",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const sql = database();
    // A load that read the stored contract and hasn't finished.
    const loading = gate();
    const load = new Pool(sql).transaction(async (tx) => {
      const contract = await minimumAppContract(tx);
      loading.reached();
      await loading.held;
      return contract;
    });
    await loading.at;
    const pauses: number[] = [];
    await expect(
      raiseStored(new Pool(sql), 5, 15, {
        attempts: 3,
        wait: async (ms) => void pauses.push(ms),
      }),
    ).rejects.toThrow("stayed in use through 3 attempts");
    expect(pauses).toHaveLength(2);
    // A later attempt gets in once the load ends.
    let attempts = 0;
    const raise = raiseStored(new Pool(sql), 5, 15, {
      wait: async () => {
        attempts += 1;
        if (attempts === 2) loading.release();
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
    });
    expect(await raise).toEqual({ before: 4, after: 5 });
    expect(await load).toBe(4);
    expect(attempts).toBeGreaterThanOrEqual(2);
    // A statement or lock timeout counts as contention too.
    expect(lockBusy({ code: "57014" })).toBe(true);
    expect(lockBusy({ code: "55P03" })).toBe(true);
    expect(lockBusy({ code: "23505" })).toBe(false);
  },
);

test.skipIf(!configured)(
  "every statement a raise runs gives up on a held lock in time, and tries again",
  async () => {
    const sql = database();
    // Something holds the stored contract's table exclusively, so even the
    // raise's first read of it waits.
    const holding = gate();
    const hold = sql.begin(async (tx) => {
      await tx`LOCK TABLE fitness_records_contract IN ACCESS EXCLUSIVE MODE`;
      holding.reached();
      await holding.held;
    });
    await holding.at;
    const pauses: number[] = [];
    const retry = {
      attempts: 2,
      lockTimeoutMs: 100,
      wait: async (ms: number) => void pauses.push(ms),
    };
    const started = performance.now();
    const lines: string[] = [];
    expect(
      await runRaise(
        new Pool(database()),
        ["5", "--testflight-build", "15"],
        {
          get: () =>
            Promise.resolve(
              Response.json({
                highest: 6,
                minimum: 4,
                deployment: null,
                database: crypto.randomUUID(),
              }),
            ),
          gh: () => Promise.reject(new Error("Not checked")),
          retry,
        },
        (line) => void lines.push(line),
      ),
    ).toBe(1);
    // Without the stored contract, no sample can be from this database.
    expect(lines).toEqual([
      "The stored contract or the records tables stayed in use through 2 attempts. The stored contract is unchanged.",
      "The stored records contract couldn't be read.",
      "https://fitness.bent.build/api/contract reports minimum 4 and highest 6.",
      "Production uses a different database.",
      "The stored records contract couldn't be read.",
      nextSteps,
    ]);
    await expect(raiseStored(new Pool(sql), 5, 15, retry)).rejects.toThrow(
      "stayed in use through 2 attempts",
    );
    expect(performance.now() - started).toBeLessThan(5000);
    expect(pauses).toHaveLength(4);
    holding.release();
    await hold;
    expect(
      await raiseStored(new Pool(sql), 5, 15, { lockTimeoutMs: 100 }),
    ).toEqual({
      before: 4,
      after: 5,
    });
  },
);

test.skipIf(!configured)(
  "main's saves running alongside a raise either finish first or are refused by the write guard",
  async () => {
    await earlier.saveRecord(owner, {
      ...change(0, defaultSettings("2026-11-01", timezone)),
    });
    let stop = false;
    const outcomes: string[] = [];
    const traffic = (async () => {
      for (let i = 0; !stop && i < 200; i++) {
        try {
          await earlier.saveRecord(owner, {
            operationId: crypto.randomUUID(),
            id: crypto.randomUUID(),
            revision: 0,
            data: {
              kind: "meal",
              date: "2026-11-20",
              name: `Meal ${i}`,
              calories: 400,
              protein: 20,
            },
          });
          outcomes.push("saved");
        } catch (error) {
          outcomes.push(error instanceof Error ? error.message : String(error));
        }
      }
    })();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await raiseStored(new Pool(database()), 5, 15)).toEqual({
      before: 4,
      after: 5,
    });
    stop = true;
    await traffic;
    expect(outcomes.length).toBeGreaterThan(0);
    for (const outcome of outcomes)
      expect(outcome === "saved" || guarded.test(outcome)).toBe(true);
    // None deadlocked, and once the raise commits the guard refuses them.
    await expect(
      earlier.saveRecord(owner, {
        operationId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 0,
        data: { kind: "weight", date: "2026-11-20", kg: 80 },
      }),
    ).rejects.toThrow(guarded);
  },
);

test.skipIf(!configured)(
  "after a raise, earlier code still reads but can't change records, receipts or proposals, and commits nothing",
  async () => {
    // Earlier code saved and loaded normally before the raise.
    const saved = await earlier.saveRecord(owner, {
      ...change(0, defaultSettings("2026-11-01", timezone)),
    });
    expect(saved.status).toBe("saved");
    expect((await earlier.loadRecords(owner)).map((r) => r.id)).toEqual([
      settingsId,
    ]);
    await raiseStored(new Pool(database()), 5, 15);
    const before = await ownerRows();

    // Its saves, assistant requests and proposals are refused.
    await expect(
      earlier.saveRecord(owner, {
        operationId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 0,
        data: { kind: "weight", date: "2026-11-20", kg: 80 },
      }),
    ).rejects.toThrow(guarded);
    await expect(
      earlier.saveRecord(owner, {
        ...change(1, defaultSettings("2026-11-02", timezone)),
        operationId: crypto.randomUUID(),
      }),
    ).rejects.toThrow(guarded);
    await expect(
      earlier.changeOnce(
        owner,
        { id: crypto.randomUUID(), fingerprint: "synthetic" },
        async () => ({ saved: true }),
      ),
    ).rejects.toThrow(guarded);
    // It still reads, without changing anything.
    expect((await earlier.loadRecords(owner)).map((r) => r.id)).toEqual([
      settingsId,
    ]);
    expect(await earlier.pendingProposal(owner)).toBeNull();
    expect(await ownerRows()).toEqual(before);

    // This code reads and saves the same records.
    const served = await loadServed(owner, 5);
    expect(served.records.find((r) => r.id === settingsId)?.revision).toBe(1);
    expect((await saveRecord(owner, change(1), 5)).status).toBe("saved");
  },
);

test.skipIf(!configured)(
  "after a raise, a transaction that declares contract 4, or none, can't write any guarded table, even changing no rows",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const sql = database();
    const writes = (table: string) => [
      `INSERT INTO ${table} SELECT * FROM ${table} WHERE false`,
      `UPDATE ${table} SET owner_id = owner_id WHERE false`,
      `UPDATE ${table} SET owner_id = owner_id`,
      `DELETE FROM ${table} WHERE false`,
      `DELETE FROM ${table} WHERE owner_id = 'integration:nobody'`,
      `TRUNCATE ${table}`,
    ];
    const attempt = (declared: string | null, statement: string) =>
      sql.begin(async (tx) => {
        if (declared !== null)
          await tx`SELECT set_config('fitness.contract', ${declared}, true)`;
        await tx.unsafe(statement);
      });
    // Before the raise every declaration may write, including none.
    for (const declared of [null, "4", "5"])
      await attempt(declared, writes("fitness_records")[0] ?? "");
    await raiseStored(new Pool(sql), 5, 15);
    const before = await ownerRows();
    for (const table of guardedTables)
      for (const statement of writes(table))
        for (const declared of [null, "", "4"]) {
          const refused = await attempt(declared, statement).then(
            () => "written",
            (error: unknown) =>
              error && typeof error === "object"
                ? Reflect.get(error, "code")
                : error,
          );
          expect([table, statement, declared, refused]).toEqual([
            table,
            statement,
            declared,
            contractGuardState,
          ]);
        }
    expect(await ownerRows()).toEqual(before);
    // Declaring contract 5 writes as before; other tables aren't guarded.
    await attempt("5", writes("fitness_records")[1] ?? "");
    await attempt(
      null,
      "UPDATE fitness_accounts SET owner_id = owner_id WHERE false",
    );
    // Reads need no declaration.
    expect(
      (await sql`SELECT id FROM fitness_records WHERE owner_id=${owner}`)
        .length,
    ).toBe(1);
  },
);

test.skipIf(!configured)(
  "an export checks the reader against the contract its own snapshot reads",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    // A contract 4 build exports while Fitness stores 4.
    const before = await exportResponse(owner, 4);
    expect(before.status).toBe(200);
    expect(
      ((await before.json()) as { records: { id: string }[] }).records.map(
        (r) => r.id,
      ),
    ).toEqual([settingsId]);
    // Authenticated before a raise, its export reads the raised contract
    // and is refused before any record is sent.
    await raiseStored(new Pool(database()), 5, 15);
    await expect(exportResponse(owner, 4)).rejects.toThrow(ReaderOutdated);
    const after = await exportResponse(owner, 5);
    expect(after.status).toBe(200);
    expect(
      ((await after.json()) as { records: { id: string }[] }).records.map(
        (r) => r.id,
      ),
    ).toEqual([settingsId]);
    // The website sends no reader and gets the records as they are.
    expect((await exportResponse(owner)).status).toBe(200);
  },
);

test.skipIf(!configured)(
  "a page's export says to reload while a newer release stores the records, and that Fitness is unavailable without a contract",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    expect((await browserExport(owner)).status).toBe(200);
    try {
      await storeContractForTests(10);
      const newer = await browserExport(owner);
      expect(newer.status).toBe(409);
      expect(newer.headers.get("cache-control")).toBe("no-store");
      expect(await newer.text()).toBe(pageOutdatedMessage);
      await forgetContractForTests();
      const missing = await browserExport(owner);
      expect(missing.status).toBe(503);
      expect(await missing.text()).toBe(
        "Fitness can't read its records contract. Try again shortly.",
      );
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "an export the client stops ends without an unhandled error",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => void unhandled.push(reason);
    process.on("unhandledRejection", listen);
    try {
      // Stopped as the export finishes, and part way through a longer one.
      for (const records of [1, 61]) {
        for (let i = 1; i < records; i++)
          await saveRecord(owner, {
            operationId: crypto.randomUUID(),
            id: crypto.randomUUID(),
            revision: 0,
            data: {
              kind: "meal",
              date: "2026-11-20",
              name: `Meal ${i}`,
              calories: 400,
              protein: 20,
            },
          });
        const response = await exportResponse(owner, 5);
        const reader = response.body?.getReader();
        if (!reader) throw new Error("The export has no body.");
        expect((await reader.read()).done).toBe(false);
        await reader.cancel();
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(unhandled).toEqual([]);
        // The snapshot's connection is free again.
        expect((await loadServed(owner, 5)).records).toHaveLength(records);
      }
      // Stopped just as the last part arrives, before the export closes:
      // a stream that throws, as streams do, on a close after a cancel.
      const Original = globalThis.ReadableStream;
      const decoder = new TextDecoder();
      class StoppedAtTheEnd<R> extends Original<R> {
        constructor(source?: UnderlyingDefaultSource<R>) {
          let stopped = false;
          super({
            ...source,
            start(controller) {
              const enqueue = controller.enqueue.bind(controller);
              const close = controller.close.bind(controller);
              controller.enqueue = (chunk?: R) => {
                if (stopped)
                  throw new TypeError(
                    "Invalid state: Controller is already closed",
                  );
                enqueue(chunk);
                if (
                  chunk instanceof Uint8Array &&
                  decoder.decode(chunk) === "]}"
                ) {
                  stopped = true;
                  void source?.cancel?.("stopped");
                }
              };
              controller.close = () => {
                if (stopped)
                  throw new TypeError(
                    "Invalid state: Controller is already closed",
                  );
                close();
              };
              return source?.start?.(controller);
            },
          });
        }
      }
      globalThis.ReadableStream = StoppedAtTheEnd as typeof ReadableStream;
      try {
        await exportResponse(owner, 5);
        await new Promise((resolve) => setTimeout(resolve, 300));
      } finally {
        globalThis.ReadableStream = Original;
      }
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listen);
    }
  },
);

test.skipIf(!configured)(
  "schema.sql, the current one or main's, applied after a raise keeps the stored contract and the write guard",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await raiseStored(new Pool(database()), 5, 15);
    const sql = database();
    await sql.begin(async (tx) => {
      await applySchema(tx);
    });
    await sql.begin(async (tx) => {
      await applySchema(tx);
    });
    // Main's schema creates nothing that's missing and leaves the guard.
    await sql.begin(async (tx) => {
      await tx.unsafe(await Bun.file(earlierSchema).text());
    });
    expect(await storedNumber()).toBe(5);
    await expect(
      earlier.saveRecord(owner, {
        ...change(1, defaultSettings("2026-11-02", timezone)),
        operationId: crypto.randomUUID(),
      }),
    ).rejects.toThrow(guarded);
    expect((await earlier.loadRecords(owner)).map((r) => r.id)).toEqual([
      settingsId,
    ]);
    expect((await saveRecord(owner, change(1), 5)).status).toBe("saved");
  },
);

test.skipIf(!configured)(
  "restoring records without their contract cannot initialize them at contract 4",
  async () => {
    const sql = database();
    await raiseStored(new Pool(sql), 5, 15);
    const legacy = await Bun.file(renamingSchema).text();
    await sql`DELETE FROM fitness_records_contract WHERE singleton`;
    await expect(sql.begin((tx) => tx.unsafe(legacy))).rejects.toThrow(
      "below the last raise",
    );
    await expect(applySchema(sql)).rejects.toThrow("has no row");
    await sql`DROP TABLE fitness_records_contract`;
    try {
      await expect(applySchema(sql)).rejects.toThrow(
        "fitness_records_contract is missing",
      );
      // The legacy schema can recreate the table, but its records writes
      // must still be refused by the floor stored outside the table.
      await sql.begin((tx) => tx.unsafe(legacy));
      await expect(
        sql`DELETE FROM fitness_records WHERE false`,
      ).rejects.toMatchObject({
        code: "FC002",
      });
      await expect(minimumAppContract()).rejects.toThrow(ContractUnavailable);
      expect((await handleContractStatus()).status).toBe(503);
      await expect(raiseStored(new Pool(sql), 5, 15)).rejects.toThrow(
        "The database has no stored records contract.",
      );
      await expect(applySchema(sql)).rejects.toThrow("below the last raise");
    } finally {
      await sql`DROP TABLE IF EXISTS fitness_records_contract`;
      await sql.unsafe(`
        CREATE TABLE fitness_records_contract (
          singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
          contract integer NOT NULL CHECK (contract > 0)
        );
        INSERT INTO fitness_records_contract VALUES (true, 5);
      `);
      await applySchema(sql);
    }
  },
);

test.skipIf(!configured)(
  "a legacy write with a repeatable-read snapshot from before the raise fails",
  async () => {
    const sql = database();
    const reading = gate();
    const write = sql.begin("isolation level repeatable read", async (tx) => {
      await tx`SELECT contract FROM fitness_records_contract WHERE singleton`;
      reading.reached();
      await reading.held;
      await tx`DELETE FROM fitness_records WHERE false`;
    });
    await reading.at;
    try {
      await raiseStored(new Pool(sql), 5, 15);
    } finally {
      reading.release();
    }
    await expect(write).rejects.toMatchObject({ code: "40001" });
  },
);

const raiseArgs = (target = "5", build = "15") => [
  target,
  "--testflight-build",
  build,
];
const ghFor5 = () =>
  github([run(sha("a"), 1)], {
    [sha("a")]: { contract: 5, build: "15", compare: "identical" },
  }).gh;
const contractUrl = "https://fitness.bent.build/api/contract";
const reports = (minimum: number, highest = appContract) =>
  `${contractUrl} reports minimum ${minimum} and highest ${highest}.`;
const testflightLine = `TestFlight build 15 comes from ${sha("a")} (https://github.com/bentbrain/bent-mono/actions/runs/1).`;
/** Runs the raise with production answering `answer(call)`, recording its lines. */
async function raiseWith(
  args: string[],
  answer: (call: number) => Promise<Response>,
  options: {
    gh?: (path: string, raw?: boolean) => Promise<string>;
    beforeCommit?: () => Promise<void>;
    sql?: ReturnType<typeof database>;
    retry?: {
      attempts?: number;
      lockTimeoutMs?: number;
      wait?: (ms: number) => Promise<void>;
    };
  } = {},
) {
  const lines: string[] = [];
  let calls = 0;
  const code = await runRaise(
    new Pool(options.sql ?? database()),
    args,
    {
      get: () => answer(++calls),
      gh: options.gh ?? ghFor5(),
      beforeCommit: options.beforeCommit,
      retry: options.retry,
    },
    (line) => void lines.push(line),
  );
  return { code, lines, calls };
}
const real = () => handleContractStatus();
const answered = (status: number, body: unknown = { error: "x" }) =>
  Promise.resolve(Response.json(body, { status }));
/** The schema this suite runs in, which holds its stored contract. */
const suiteSchema = () =>
  new URL(isolated.url).searchParams.get("search_path") ?? "";
/** The revision of the suite owner's settings record. */
const settingsRevision = async () =>
  Number(
    (
      await database()`SELECT revision FROM fitness_records WHERE owner_id=${owner} AND id=${settingsId}`
    )[0]?.revision,
  );
/** Every row the suite owner has in the guarded tables, as text. */
const ownerRows = async () => {
  const rows: string[] = [];
  for (const table of guardedTables)
    for (const row of await database().unsafe(
      `SELECT to_jsonb(t) AS row FROM ${table} t WHERE owner_id = $1`,
      [owner],
    ))
      rows.push(`${table} ${JSON.stringify(row.row)}`);
  return rows.sort();
};
/** The records contract this suite's database stores. */
const storedNumber = async () =>
  Number(
    (await database()`SELECT contract FROM fitness_records_contract`)[0]
      ?.contract ?? 4,
  );
/** The identity of the database the command raises. */
const databaseId = async () =>
  String(
    (await database()`SELECT database_id FROM fitness_records_contract`)[0]
      ?.database_id,
  );
/** A production reply with a valid range, from this database unless `id` says otherwise. */
/** The nonce the last raise run stored, as /api/contract reports it. */
const storedNonce = async () => {
  const [row] =
    await database()`SELECT raise_nonce FROM fitness_records_contract`;
  return typeof row?.raise_nonce === "string" ? row.raise_nonce : null;
};
/**
 * A production reply with a valid range, from this database and with
 * the run's nonce unless `id` or `extra` say otherwise.
 */
const range = async (
  highest: number,
  minimum: number,
  id?: string,
  extra: Record<string, unknown> = {},
) =>
  Response.json({
    highest,
    minimum,
    deployment: null,
    database: id ?? (await databaseId()),
    nonce: await storedNonce(),
    schema: suiteSchema(),
    ...extra,
  });

test.skipIf(!configured)(
  "production migration verifies the live database, schema and current main before committing",
  async () => {
    const sql = database();
    const pool = new Pool(sql);
    const deployment = "dpl_fitnessProduction";
    const previousNonce = await storedNonce();
    await sql`ALTER TABLE fitness_health_samples DROP COLUMN plan_session_id`;
    try {
      await expect(
        migrateProduction(pool, () =>
          range(6, 4, crypto.randomUUID(), { deployment }),
        ),
      ).rejects.toThrow(
        "Fitness production reports a different database, schema or stored contract.",
      );
      expect(await storedNonce()).toBe(previousNonce);
      await expect(
        migrateProduction(pool, () =>
          range(6, 4, undefined, { deployment, nonce: previousNonce }),
        ),
      ).rejects.toThrow(
        "Fitness production did not confirm this database's migration check value.",
      );
      expect((await handleContractStatus()).status).toBe(503);
      const sample = () => range(6, 4, undefined, { deployment });
      await expect(
        migrateProduction(pool, sample, () =>
          requireCurrentReleaseMain(sha("a"), async () =>
            JSON.stringify({ object: { sha: sha("b") } }),
          ),
        ),
      ).rejects.toThrow("The release source is no longer current main.");
      expect((await handleContractStatus()).status).toBe(503);
      await sql`ALTER TABLE fitness_health_samples ADD COLUMN plan_session_id text`;
      await expect(migrateProduction(pool, sample)).rejects.toThrow(
        "Fitness's Health sample session column must allow a UUID or null.",
      );
      expect((await handleContractStatus()).status).toBe(503);
      await sql`ALTER TABLE fitness_health_samples DROP COLUMN plan_session_id`;
      await migrateProduction(pool, (url) => {
        expect(url).toBe(contractUrl);
        return range(6, 4, undefined, { deployment });
      });
      expect((await handleContractStatus()).status).toBe(200);
      expect(await storedNumber()).toBe(4);
    } finally {
      await sql`ALTER TABLE fitness_health_samples DROP COLUMN IF EXISTS plan_session_id`;
      await applySchema(sql);
    }
  },
);

test.skipIf(!configured)(
  "a release whose main SHA advanced rolls back the contract raise",
  async () => {
    let checked = false;
    const result = await raiseWith(raiseArgs(), real, {
      beforeCommit: () =>
        requireCurrentReleaseMain(sha("a"), async (path) => {
          expect(path).toBe("repos/bentbrain/bent-mono/git/ref/heads/main");
          checked = true;
          return JSON.stringify({ object: { sha: sha("b") } });
        }),
    });
    expect(checked).toBe(true);
    expect(result.code).toBe(1);
    expect(result.lines).toContain(
      "The release source is no longer current main. The database operation was rolled back.",
    );
    expect(await storedNumber()).toBe(4);
  },
);

/** The facts every run ends with: two reads of the stored contract around one sample. */
const ending = (
  stored: number,
  sample: string | readonly string[] = reports(stored),
  after = stored,
) => [
  `Fitness stores records contract ${stored}.`,
  ...(typeof sample === "string" ? [sample] : sample),
  `After that sample, Fitness stores records contract ${after}.`,
  nextSteps,
];
const elsewhere = "Production uses a different database.";
const unplaced = "Production didn't report which schema it reads.";
const otherSchema =
  "Production reads its records contract from another schema of that database.";
const otherNonce =
  "Production didn't report this run's check value; another raise may have replaced it, or production runs older code.";

test.skipIf(!configured)(
  "this code saves, loads, imports Apple Health samples and exports before and after a raise",
  async () => {
    let day = 10;
    const exercise = async (reader: number) => {
      const id = crypto.randomUUID();
      expect(
        (
          await saveRecord(
            owner,
            {
              operationId: crypto.randomUUID(),
              id,
              revision: 0,
              data: { kind: "weight", date: `2026-11-${day++}`, kg: 80 },
            },
            reader,
          )
        ).status,
      ).toBe("saved");
      const run = crypto.randomUUID();
      await changeHealth(owner, async (change) => {
        await change.save({
          operationId: crypto.randomUUID(),
          id: run,
          revision: 0,
          data: { kind: "weight", date: `2026-11-${day++}`, kg: 81 },
        });
        await change.link([
          {
            sample: crypto.randomUUID(),
            recordId: run,
            date: "2026-11-20",
            matched: false,
            revision: 1,
            distanceKm: null,
            minutes: null,
            planSessionId: null,
          },
        ]);
      });
      const loaded = await loadServed(owner, reader);
      expect(loaded.records.map((record) => record.id)).toEqual(
        expect.arrayContaining([id, run]),
      );
      const exported = await exportResponse(owner, reader);
      expect(exported.status).toBe(200);
      expect(
        ((await exported.json()) as { records: { id: string }[] }).records.map(
          (record) => record.id,
        ),
      ).toEqual(expect.arrayContaining([id, run]));
    };
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await exercise(4);
    expect(await raiseWith(raiseArgs(), real)).toMatchObject({ code: 0 });
    await exercise(5);
    const [links] =
      await database()`SELECT count(*)::int AS rows FROM fitness_health_samples WHERE owner_id=${owner}`;
    expect(links?.rows).toBe(2);
  },
);

test.skipIf(!configured)(
  "a raise refuses while a guarded table lacks the write guard, or the guard lets a write through",
  async () => {
    const admin = database();
    const missing = (tables: string) =>
      `The write guard isn't installed and enabled on ${tables}. Apply schema.sql with bun run db:migrate. The stored contract is unchanged.`;
    const refused = async (fact: string) => {
      const result = await raiseWith(raiseArgs(), real);
      expect(result.code).toBe(1);
      expect(result.lines).toContain(fact);
      expect(await storedNumber()).toBe(4);
    };
    try {
      await admin.unsafe(
        "ALTER TABLE fitness_operations DISABLE TRIGGER fitness_require_contract",
      );
      await refused(missing("fitness_operations"));
      await admin.unsafe(
        "ALTER TABLE fitness_operations ENABLE REPLICA TRIGGER fitness_require_contract",
      );
      await refused(missing("fitness_operations"));
      await admin.unsafe(
        "DROP TRIGGER fitness_require_contract ON fitness_health_samples",
      );
      await refused(missing("fitness_health_samples, fitness_operations"));
      // A trigger for some statements only.
      await applySchema(admin);
      await admin.unsafe(`
        DROP TRIGGER fitness_require_contract ON fitness_records;
        CREATE TRIGGER fitness_require_contract BEFORE INSERT OR UPDATE ON fitness_records
          FOR EACH STATEMENT EXECUTE FUNCTION fitness_require_contract()`);
      await refused(missing("fitness_records"));
      // A guard function that refuses nothing.
      await applySchema(admin);
      await admin.unsafe(`
        CREATE OR REPLACE FUNCTION fitness_require_contract() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`);
      await refused(
        "With contract 4 declared, INSERT, UPDATE, DELETE on fitness_records wasn't refused by the write guard. The stored contract is unchanged.",
      );
    } finally {
      await applySchema(admin);
    }
    expect(await raiseWith(raiseArgs(), real)).toMatchObject({ code: 0 });
  },
);

/** The SQLSTATE a statement fails with, or "done" when it succeeds. */
const outcome = (statement: Promise<unknown>) =>
  statement.then(
    () => "done",
    (error: unknown) =>
      error && typeof error === "object" ? Reflect.get(error, "code") : error,
  );

test.skipIf(!configured)(
  "main's schema.sql from before this release can't create tables under the renamed names that take reads or writes after a raise",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const sql = database();
    const renamingMigration = async () =>
      outcome(
        sql.begin(async (tx) => {
          await tx.unsafe(await Bun.file(renamingSchema).text());
        }),
      );
    // At contract 4 it applies as before, and this code keeps saving.
    expect(await renamingMigration()).toBe("done");
    expect(
      (
        await saveRecord(
          owner,
          change(1, defaultSettings("2026-11-02", timezone)),
          4,
        )
      ).status,
    ).toBe("saved");
    expect(await raiseWith(raiseArgs(), real)).toMatchObject({ code: 0 });
    const before = await ownerRows();
    // After the raise it stops at its first index on a placeholder, and
    // nothing it ran stays.
    expect(await renamingMigration()).toBe("42809");
    const renamed = [
      "fitness_records_c5",
      "fitness_operations_c5",
      "fitness_plan_proposals_c5",
    ];
    for (const table of renamed) {
      const [kind] =
        await sql`SELECT relkind FROM pg_class WHERE oid = to_regclass(${table})`;
      expect(kind?.relkind).toBe("v");
    }
    // Its reads and writes under those names fail, declared or not.
    for (const declared of [null, "4", "5"]) {
      const attempt = (statement: string) =>
        outcome(
          sql.begin(async (tx) => {
            if (declared !== null)
              await tx`SELECT set_config('fitness.contract', ${declared}, true)`;
            await tx.unsafe(statement, [owner]);
          }),
        );
      for (const table of renamed) {
        expect(
          await attempt(`SELECT * FROM ${table} WHERE owner_id = $1`),
        ).toBe(contractGuardState);
        expect(await attempt(`DELETE FROM ${table} WHERE owner_id = $1`)).toBe(
          contractGuardState,
        );
      }
      expect(
        await attempt(
          `INSERT INTO fitness_records_c5(owner_id,id,revision,data) VALUES($1,gen_random_uuid(),1,'{"kind":"weight","date":"2026-11-21","kg":80}')`,
        ),
      ).toBe(contractGuardState);
      expect(
        await attempt(
          `INSERT INTO fitness_operations_c5(owner_id,id,fingerprint,result) VALUES($1,gen_random_uuid(),'x','{}')`,
        ),
      ).toBe(contractGuardState);
      expect(
        await attempt(
          `INSERT INTO fitness_plan_proposals_c5(owner_id,id,plan) VALUES($1,gen_random_uuid(),'{}')`,
        ),
      ).toBe(contractGuardState);
      expect(
        await attempt(
          `UPDATE fitness_records_c5 SET revision = revision + 1 WHERE owner_id = $1`,
        ),
      ).toBe(contractGuardState);
    }
    expect(await ownerRows()).toEqual(before);
    expect((await saveRecord(owner, change(2), 5)).status).toBe("saved");
  },
);

/**
 * Runs `work` in a transaction that rolls back once it has run, so its
 * changes stay out of other tests. Errors from `work` are thrown as they are.
 */
async function rolledBack(
  work: (tx: postgres.TransactionSql) => Promise<void>,
) {
  const rollBack = new Error("Rolled back after the checks.");
  try {
    await database().begin(async (tx) => {
      await work(tx);
      throw rollBack;
    });
  } catch (error) {
    if (error !== rollBack) throw error;
  }
}

test.skipIf(!configured)(
  "the placeholders leave the records, receipts and proposals tables' columns free to change",
  async () => {
    for (const statement of [
      "ALTER TABLE fitness_records DROP COLUMN mcp_connection",
      "ALTER TABLE fitness_records RENAME COLUMN updated_at TO changed_at",
      "ALTER TABLE fitness_operations ALTER COLUMN fingerprint TYPE varchar(100)",
      "ALTER TABLE fitness_plan_proposals ALTER COLUMN plan_details TYPE json",
      "ALTER TABLE fitness_plan_proposals DROP COLUMN custom_exercise_movements",
    ])
      await rolledBack(async (tx) => {
        await tx`SELECT fitness_reserve_renamed(7)`;
        await tx.unsafe(statement);
        // A raise reserves its target's names after such a change.
        await tx`SELECT fitness_reserve_renamed(8)`;
        await applySchema(tx);
      });
  },
);

test.skipIf(!configured)(
  "schema.sql frees the columns placeholders from earlier releases pinned, keeping their privileges, and they still refuse earlier code",
  async () => {
    const columns = async (tx: postgres.TransactionSql, view: string) =>
      (
        await tx`SELECT column_name FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = ${view}
          ORDER BY ordinal_position`
      ).map((row) => String(row.column_name));
    const searchPaths = async (tx: postgres.TransactionSql) =>
      (
        await tx`SELECT p.proconfig FROM pg_proc p
          WHERE p.pronamespace = current_schema()::regnamespace
            AND p.proname ~ '_c5_refuse$'`
      ).map((row) => row.proconfig);
    const role = () =>
      "fitness_legacy_" + crypto.randomUUID().replaceAll("-", "");
    await rolledBack(async (tx) => {
      // The placeholders as main created them before this release.
      for (const base of [
        "fitness_records",
        "fitness_operations",
        "fitness_plan_proposals",
      ])
        await tx.unsafe(`
              DROP VIEW ${base}_c5;
              DROP FUNCTION ${base}_c5_refuse();
              CREATE FUNCTION ${base}_c5_refuse() RETURNS SETOF ${base} LANGUAGE plpgsql
                AS $read$ BEGIN RAISE EXCEPTION 'Earlier placeholder' USING ERRCODE = 'FC001'; END $read$;
              CREATE VIEW ${base}_c5 AS SELECT * FROM ${base}_c5_refuse();
              CREATE TRIGGER fitness_refuse_renamed INSTEAD OF INSERT OR UPDATE OR DELETE ON ${base}_c5
                FOR EACH ROW EXECUTE FUNCTION fitness_refuse_renamed();`);
      // A placeholder someone customised with a view option and a column
      // collation keeps both.
      await tx.unsafe(`
            ALTER VIEW fitness_plan_proposals_c5 SET (security_barrier = true);
            DROP VIEW fitness_operations_c5;
            CREATE VIEW fitness_operations_c5 AS
              SELECT owner_id COLLATE "C" AS owner_id, id, fingerprint, result, created_at
              FROM fitness_operations_c5_refuse();
            CREATE TRIGGER fitness_refuse_renamed INSTEAD OF INSERT OR UPDATE OR DELETE ON fitness_operations_c5
              FOR EACH ROW EXECUTE FUNCTION fitness_refuse_renamed();`);
      // Roles earlier code runs as: one granted reads of a placeholder,
      // one granted a column of another whose refuser is closed to PUBLIC,
      // one granting reads it holds with grant option, one with reads but
      // no EXECUTE on the refuser, and one reading through a view in its
      // own schema. The owner lacks TRIGGER on one view.
      const [legacy, column, grantor, grantee, extra, forwarder] = [
        role(),
        role(),
        role(),
        role(),
        role(),
        role(),
      ];
      const schema = suiteSchema();
      await tx.unsafe(`
            CREATE ROLE ${legacy}; CREATE ROLE ${column}; CREATE ROLE ${grantor};
            CREATE ROLE ${grantee}; CREATE ROLE ${extra}; CREATE ROLE ${forwarder};
            CREATE SCHEMA ${forwarder};
            CREATE TABLE ${forwarder}.empty (id text);
            CREATE VIEW ${forwarder}.records AS SELECT * FROM fitness_records_c5;
            GRANT USAGE ON SCHEMA ${forwarder} TO ${forwarder};
            GRANT SELECT ON ${forwarder}.records TO ${forwarder};
            GRANT USAGE ON SCHEMA ${schema} TO ${legacy}, ${column}, ${grantor}, ${grantee}, ${extra};
            GRANT SELECT, INSERT ON fitness_records_c5 TO ${legacy};
            GRANT EXECUTE ON FUNCTION fitness_records_c5_refuse() TO ${legacy};
            REVOKE EXECUTE ON FUNCTION fitness_operations_c5_refuse() FROM PUBLIC;
            GRANT SELECT (owner_id) ON fitness_operations_c5 TO ${column};
            GRANT EXECUTE ON FUNCTION fitness_operations_c5_refuse() TO ${column};
            GRANT SELECT ON fitness_operations_c5 TO ${extra};
            GRANT SELECT ON fitness_plan_proposals_c5 TO ${grantor} WITH GRANT OPTION;
            SET LOCAL ROLE ${grantor};
            GRANT SELECT ON fitness_plan_proposals_c5 TO ${grantee};
            RESET ROLE;
            REVOKE TRIGGER ON fitness_plan_proposals_c5 FROM CURRENT_USER;
            -- Default privileges granted after the placeholders were made.
            ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT EXECUTE ON FUNCTIONS TO ${extra};
            ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT ALL ON TABLES TO ${extra};
            ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;`);
      const privileges = async () =>
        tx`
              SELECT c.relname AS name, c.oid::int AS oid, c.relowner::regrole::text AS owner,
                c.relacl::text[] AS acl, c.reloptions AS options,
                (SELECT array_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attcollation::regcollation::text || '=' || coalesce(a.attacl::text, '') ORDER BY a.attnum)
                  FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0) AS columns
              FROM pg_class c
              WHERE c.relnamespace = current_schema()::regnamespace
                AND c.relname ~ '_c5$'
              UNION ALL
              SELECT p.proname, p.oid::int, p.proowner::regrole::text, p.proacl::text[], NULL, NULL
              FROM pg_proc p
              WHERE p.pronamespace = current_schema()::regnamespace
                AND p.proname ~ '_c5_refuse$'
              ORDER BY 1`;
      const as = (name: string, statement: string) =>
        outcome(
          tx.savepoint(async (inner) => {
            await inner.unsafe(`SET LOCAL ROLE ${name}`);
            await inner.unsafe(statement);
          }),
        );
      const access = async () => ({
        legacy: await as(legacy, "SELECT * FROM fitness_records_c5"),
        column: await as(column, "SELECT owner_id FROM fitness_operations_c5"),
        extra: await as(extra, "SELECT * FROM fitness_operations_c5"),
        filtered: await as(
          extra,
          "SELECT * FROM fitness_operations_c5 WHERE owner_id = 'x'",
        ),
        grantee: await as(grantee, "SELECT * FROM fitness_plan_proposals_c5"),
        forwarder: await as(forwarder, `SELECT * FROM ${forwarder}.records`),
        forwarded: await as(
          forwarder,
          `SELECT * FROM ${forwarder}.records WHERE owner_id = 'x'`,
        ),
      });
      // Joins with an empty table the planner hasn't analysed end the same
      // way before and after, and reach the refuser on uncustomised views.
      const joins = async () => {
        const ended: unknown[] = [];
        for (const statement of [
          `SELECT count(*) FROM ${forwarder}.empty CROSS JOIN fitness_records_c5`,
          `SELECT * FROM ${forwarder}.empty CROSS JOIN fitness_records_c5 LIMIT 1`,
          `SELECT EXISTS (SELECT 1 FROM ${forwarder}.empty CROSS JOIN fitness_records_c5)`,
          `SELECT count(*) FROM ${forwarder}.empty CROSS JOIN fitness_operations_c5`,
          `SELECT count(*) FROM ${forwarder}.empty CROSS JOIN fitness_plan_proposals_c5`,
        ])
          ended.push(
            await outcome(tx.savepoint((inner) => inner.unsafe(statement))),
          );
        return ended;
      };
      const joined = await joins();
      expect(joined.slice(0, 3)).toEqual(Array(3).fill(contractGuardState));
      const granted = await privileges();
      const allowed = await access();
      expect(allowed).toEqual({
        legacy: contractGuardState,
        column: contractGuardState,
        extra: "42501",
        filtered: "42501",
        grantee: contractGuardState,
        forwarder: contractGuardState,
        forwarded: contractGuardState,
      });
      expect(
        await outcome(
          tx.savepoint((inner) =>
            inner.unsafe(
              "ALTER TABLE fitness_records DROP COLUMN mcp_connection",
            ),
          ),
        ),
      ).toBe("2BP01");
      await applySchema(tx);
      // The views and refusers are the same objects, with the same owners,
      // grants, grantors and column grants, and refuse the same roles.
      expect(await privileges()).toEqual(granted);
      expect(await access()).toEqual(allowed);
      expect(await joins()).toEqual(joined);
      expect(await searchPaths(tx)).toEqual(
        Array(3).fill(["search_path=pg_catalog, pg_temp"]),
      );
      expect(await columns(tx, "fitness_records_c5")).toEqual([
        "owner_id",
        "id",
        "revision",
        "data",
        "mcp_connection",
        "deleted",
        "updated_at",
      ]);
      expect(await columns(tx, "fitness_operations_c5")).toEqual([
        "owner_id",
        "id",
        "fingerprint",
        "result",
        "created_at",
      ]);
      expect(await columns(tx, "fitness_plan_proposals_c5")).toEqual([
        "owner_id",
        "id",
        "status",
        "plan",
        "plan_details",
        "custom_exercise_movements",
        "created_at",
        "decided_at",
      ]);
      // Applying it again changes nothing.
      await applySchema(tx);
      expect(await privileges()).toEqual(granted);
      expect(await access()).toEqual(allowed);
      for (const statement of [
        "SELECT * FROM fitness_records_c5",
        "SELECT owner_id, data FROM fitness_records_c5",
        // A filter on the placeholder's columns still reaches the refuser.
        "SELECT * FROM fitness_records_c5 WHERE owner_id = 'x'",
        "SELECT count(*) FROM fitness_operations_c5 WHERE id IS NOT NULL",
        "UPDATE fitness_operations_c5 SET result = '{}' WHERE owner_id = 'x'",
        "DELETE FROM fitness_plan_proposals_c5 WHERE owner_id = 'x'",
        `INSERT INTO fitness_records_c5(owner_id,id,revision,data) VALUES('x',gen_random_uuid(),1,'{}')`,
        "UPDATE fitness_operations_c5 SET result = '{}'",
        "DELETE FROM fitness_plan_proposals_c5",
      ])
        expect(
          await outcome(tx.savepoint((inner) => inner.unsafe(statement))),
        ).toBe(contractGuardState);
      for (const statement of [
        "ALTER TABLE fitness_records DROP COLUMN mcp_connection",
        "ALTER TABLE fitness_operations ALTER COLUMN fingerprint TYPE varchar(100)",
        "ALTER TABLE fitness_plan_proposals RENAME COLUMN plan_details TO details",
      ])
        expect(
          await outcome(tx.savepoint((inner) => inner.unsafe(statement))),
        ).toBe("done");
      // Revoking the grant option still takes back the grants made with it.
      await tx.unsafe(
        `REVOKE GRANT OPTION FOR SELECT ON fitness_plan_proposals_c5 FROM ${grantor} CASCADE`,
      );
      expect(await as(grantee, "SELECT * FROM fitness_plan_proposals_c5")).toBe(
        "42501",
      );
    });
  },
);

test.skipIf(!configured)(
  "the stored contract only rises and the database's identity never changes, whatever UPDATE grants the role holds",
  async () => {
    // Wider than the documented runtime grants: UPDATE on every column.
    const runtime = await roleWith(
      `${runtimeGrants}; GRANT UPDATE ON fitness_records_contract TO ROLE`,
    );
    const stored = async () => {
      const [row] =
        await database()`SELECT contract, database_id FROM fitness_records_contract WHERE singleton`;
      return row;
    };
    try {
      const before = await stored();
      for (const sql of [database(), runtime.sql]) {
        expect(
          await outcome(
            sql`UPDATE fitness_records_contract SET contract = 3 WHERE singleton`,
          ),
        ).toBe("FC003");
        expect(
          await outcome(
            sql`UPDATE fitness_records_contract SET database_id = gen_random_uuid() WHERE singleton`,
          ),
        ).toBe("FC003");
      }
      // The table's owner, which can insert, meets the trigger in an upsert.
      expect(
        await outcome(
          database()`INSERT INTO fitness_records_contract(singleton, contract) VALUES (true, 1)
            ON CONFLICT (singleton) DO UPDATE SET contract = EXCLUDED.contract`,
        ),
      ).toBe("FC003");
      expect(await stored()).toEqual(before);
      // Changes that keep both still go through, as a raise's do.
      expect(
        await outcome(
          database()`UPDATE fitness_records_contract SET raise_nonce = gen_random_uuid(), contract = contract + 1 WHERE singleton`,
        ),
      ).toBe("done");
      expect(await stored()).toEqual({ ...before, contract: 5 });
    } finally {
      await runtime.end();
    }
  },
);

test.skipIf(!configured)(
  "every function schema.sql defines searches pg_catalog first",
  async () => {
    await rolledBack(async (tx) => {
      // Earlier schema.sql files that other tests apply set other paths.
      await applySchema(tx);
      await tx`SELECT fitness_reserve_renamed(6)`;
      const rows = await tx`
            SELECT p.proname AS name, p.proconfig AS config
            FROM pg_proc p
            WHERE p.pronamespace = current_schema()::regnamespace
              AND p.proname LIKE 'fitness%'
              AND p.proname <> 'fitness_contract_floor'
            ORDER BY p.proname`;
      expect(rows.length).toBeGreaterThan(8);
      for (const row of rows)
        expect({ name: row.name, config: row.config }).toEqual({
          name: row.name,
          config: ["search_path=pg_catalog, pg_temp"],
        });
    });
  },
);

test.skipIf(!configured)(
  "without the stored contract's row every write is refused, and the migration stops instead of starting again at 4",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const sql = database();
    const before = await ownerRows();
    await forgetContractForTests();
    try {
      for (const declared of [null, "4", "5"])
        expect(
          await outcome(
            sql.begin(async (tx) => {
              if (declared !== null)
                await tx`SELECT set_config('fitness.contract', ${declared}, true)`;
              await tx`UPDATE fitness_records SET revision = revision WHERE owner_id = ${owner}`;
            }),
          ),
        ).toBe("FC002");
      await expect(saveRecord(owner, change(1), 5)).rejects.toThrow(
        ContractUnavailable,
      );
      await expect(applySchema(sql)).rejects.toThrow(
        "fitness_records_contract has no row, so Fitness can't tell which records contract its records use. Restore the table together with the records, then apply schema.sql again.",
      );
      await expect(migrate(new Pool(sql))).rejects.toThrow("has no row");
      const [rows] =
        await sql`SELECT count(*)::int AS rows FROM fitness_records_contract`;
      expect(rows?.rows).toBe(0);
      expect(await ownerRows()).toEqual(before);
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "the migration and a save that locked its account first both finish, without a deadlock",
  async () => {
    const sql = database();
    // A save in the order this code takes locks: the account, then the
    // stored contract, then the records.
    const saving = gate();
    const save = sql.begin(async (tx) => {
      await tx`INSERT INTO fitness_accounts(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
      await tx`SELECT owner_id FROM fitness_accounts WHERE owner_id=${owner} FOR UPDATE`;
      saving.reached();
      await saving.held;
      await tx`SELECT contract FROM fitness_records_contract WHERE singleton FOR SHARE`;
      await tx`INSERT INTO fitness_records(owner_id,id,revision,data) VALUES(${owner},${crypto.randomUUID()},1,${sql.json({ kind: "weight", date: "2026-11-20", kg: 80 })})`;
      return "saved";
    });
    await saving.at;
    // The migration's first attempt finds the account table in use and
    // gives up at once, holding nothing, before this fallback lets the
    // save go on.
    let waits = 0;
    let fellBack = false;
    const fallback = setTimeout(() => {
      fellBack = true;
      saving.release();
    }, 500);
    const migrating = migrate(new Pool(sql), {
      wait: async () => {
        waits += 1;
        saving.release();
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
    });
    try {
      expect(await save).toBe("saved");
      await migrating;
    } finally {
      clearTimeout(fallback);
    }
    expect(waits).toBeGreaterThanOrEqual(1);
    expect(fellBack).toBe(false);
  },
);

test.skipIf(!configured)(
  "a raise samples production with every lock held, says each fact in order, and exits 0 once production serves the new contract",
  async () => {
    // The sample before committing reaches the real handler while the
    // raise holds the stored contract and the tables. It answers with the
    // contract from before the raise, without waiting for it.
    const other = postgres(isolated.url, {
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    });
    let held = false;
    const identity = await databaseId();
    const result = await raiseWith(raiseArgs(), async (call) => {
      if (call === 3) {
        const busy =
          await other`SELECT contract FROM fitness_records_contract WHERE singleton FOR SHARE NOWAIT`.catch(
            (error: unknown) => error,
          );
        held = lockBusy(busy);
      }
      return real();
    });
    await other.end();
    expect(held).toBe(true);
    // The raise, and schema.sql applied again, keep the database's identity.
    expect(await databaseId()).toBe(identity);
    await applySchema(database());
    expect(await databaseId()).toBe(identity);
    expect(result).toEqual({
      code: 0,
      calls: 4,
      lines: [
        "Fitness stores records contract 4.",
        reports(4),
        testflightLine,
        reports(4),
        reports(4),
        "Raised the stored records contract from 4 to 5.",
        ...ending(5),
      ],
    });
    expect(await storedNumber()).toBe(5);

    // Running it again with the stored contract changes nothing and takes
    // one sample.
    expect(await raiseWith(raiseArgs(), real)).toEqual({
      code: 0,
      calls: 1,
      lines: [
        "Fitness stores records contract 5.",
        "The stored contract is unchanged.",
        ...ending(5),
      ],
    });
    // A lower target changes nothing either, and the stored contract isn't it.
    expect((await raiseWith(raiseArgs("4"), real)).code).toBe(1);
  },
);

test.skipIf(!configured)(
  "a failed sample before the lock, after GitHub or before the commit leaves everything as it was and exits 1",
  async () => {
    const before = [
      "Fitness stores records contract 4.",
      reports(4),
      testflightLine,
      reports(4),
    ];
    for (const [failing, answer, stopped] of [
      [
        1,
        () => answered(503),
        [
          before[0],
          `${contractUrl} answered 503.`,
          "The stored contract is unchanged.",
        ],
      ],
      [
        2,
        () => answered(503),
        [
          ...before.slice(0, 3),
          `${contractUrl} answered 503.`,
          "The stored contract is unchanged.",
        ],
      ],
      [
        3,
        () => answered(503),
        [
          ...before,
          `${contractUrl} answered 503.`,
          "That sample was taken with the raise ready to commit. The stored contract is unchanged.",
        ],
      ],
      // Production serving another minimum than the stored contract, before
      // the lock and with the raise ready to commit.
      [
        1,
        () => range(5, 5),
        [
          before[0],
          reports(5, 5),
          "Production's minimum isn't the stored records contract 4.",
          "The stored contract is unchanged.",
        ],
      ],
      [
        3,
        () => range(5, 5),
        [
          ...before,
          reports(5, 5),
          "Production's minimum isn't the stored records contract 4.",
          "That sample was taken with the raise ready to commit. The stored contract is unchanged.",
        ],
      ],
    ] as const) {
      await storeContractForTests(4);
      const result = await raiseWith(raiseArgs(), (call) =>
        call === failing ? answer() : real(),
      );
      expect(result).toEqual({
        code: 1,
        calls: failing + 1,
        lines: [...stopped, ...ending(4)],
      });
      expect(await minimumAppContract()).toBe(4);
      expect(await storedNumber()).toBe(4);
    }
    // A reply whose minimum is above its highest isn't a valid sample.
    const id = await databaseId();
    expect(
      await raiseWith(raiseArgs(), (call) =>
        call === 1
          ? answered(200, {
              highest: 4,
              minimum: 5,
              deployment: null,
              database: id,
            })
          : real(),
      ),
    ).toEqual({
      code: 1,
      calls: 2,
      lines: [
        "Fitness stores records contract 4.",
        `${contractUrl} didn't report a valid records contract range.`,
        "The stored contract is unchanged.",
        ...ending(4),
      ],
    });
    // Production that doesn't understand the target, and no TestFlight run.
    expect((await raiseWith(raiseArgs(), () => range(4, 4))).lines).toEqual([
      "Fitness stores records contract 4.",
      reports(4, 4),
      "The stored contract is unchanged.",
      ...ending(4, reports(4, 4)),
    ]);
    const unreleased = await raiseWith(raiseArgs(), real, {
      gh: github([], {}).gh,
    });
    expect(unreleased.code).toBe(1);
    expect(unreleased.lines.slice(0, 3)).toEqual([
      "Fitness stores records contract 4.",
      reports(4),
      "GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract 5.",
    ]);
    expect(await minimumAppContract()).toBe(4);
  },
);

test.skipIf(!configured)(
  "a raise whose DATABASE_URL isn't production's database renames nothing and exits 1",
  async () => {
    // The command's database stores 4, and production serves 5 from
    // another database.
    const other = crypto.randomUUID();
    expect(await raiseWith(raiseArgs(), () => range(5, 5, other))).toEqual({
      code: 1,
      calls: 2,
      lines: [
        "Fitness stores records contract 4.",
        reports(5, 5),
        elsewhere,
        "The stored contract is unchanged.",
        ...ending(4, [reports(5, 5), elsewhere]),
      ],
    });
    expect(await storedNumber()).toBe(4);
    // Raised, but the final sample comes from another database.
    const raised = await raiseWith(raiseArgs(), (call) =>
      call === 4 ? range(5, 5, other) : real(),
    );
    expect(raised.code).toBe(1);
    expect(raised.lines.slice(-6)).toEqual([
      "Raised the stored records contract from 4 to 5.",
      ...ending(5, [reports(5, 5), elsewhere]),
    ]);
  },
);

test.skipIf(!configured)(
  "a raise on a copy of production's database, with its identity, renames nothing and exits 1",
  async () => {
    // Another schema with the same identity stands in for the production
    // database this one was copied from; production reads that one.
    const schema =
      "fitness_original_" + crypto.randomUUID().replaceAll("-", "");
    const admin = database();
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    const target = new URL(isolated.databaseUrl);
    const original = postgres(target.href, {
      max: 2,
      prepare: false,
      onnotice: () => undefined,
      connection: { search_path: schema },
    });
    try {
      await applySchema(original);
      const identity = await databaseId();
      await rewriteContractForTests(
        original,
        (tx) => tx`UPDATE fitness_records_contract SET database_id=${identity}`,
      );
      const production = async () => {
        setDatabaseForTests(original);
        try {
          return await handleContractStatus();
        } finally {
          setDatabaseForTests(isolated.pool());
        }
      };
      expect(await raiseWith(raiseArgs(), production)).toEqual({
        code: 1,
        calls: 2,
        lines: [
          "Fitness stores records contract 4.",
          reports(4),
          otherSchema,
          otherNonce,
          "The stored contract is unchanged.",
          ...ending(4, [reports(4), otherSchema, otherNonce]),
        ],
      });
      expect(await storedNumber()).toBe(4);
    } finally {
      await original.end();
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
    }
  },
);

test.skipIf(!configured)(
  "a raise refuses a production deployment that reports neither its schema nor the check value",
  async () => {
    const older = [unplaced, otherNonce];
    // A deployment from before this release, before the lock and with the
    // raise ready to commit.
    for (const [failing, stopped] of [
      [
        1,
        [
          "Fitness stores records contract 4.",
          reports(4, 5),
          ...older,
          "The stored contract is unchanged.",
        ],
      ],
      [
        3,
        [
          "Fitness stores records contract 4.",
          reports(4),
          testflightLine,
          reports(4),
          reports(4, 5),
          ...older,
          "That sample was taken with the raise ready to commit. The stored contract is unchanged.",
        ],
      ],
    ] as const) {
      await storeContractForTests(4);
      const result = await raiseWith(raiseArgs(), (call) =>
        call === failing
          ? range(5, 4, undefined, { schema: undefined, nonce: undefined })
          : real(),
      );
      expect(result).toEqual({
        code: 1,
        calls: failing + 1,
        lines: [...stopped, ...ending(4)],
      });
      expect(await storedNumber()).toBe(4);
    }
  },
);

test.skipIf(!configured)(
  "a deployment that understands an earlier contract than the stored one answers 503",
  async () => {
    // As after a later raise this deployment doesn't understand.
    await storeContractForTests(10);
    const reply = await handleContractStatus();
    expect(reply.status).toBe(503);
    expect(await reply.json()).toEqual({
      error:
        "This deployment doesn't understand the records contract Fitness stores.",
    });
    const result = await raiseWith(raiseArgs("10"), real);
    expect(result).toEqual({
      code: 1,
      calls: 1,
      lines: [
        "Fitness stores records contract 10.",
        "The stored contract is unchanged.",
        ...ending(10, `${contractUrl} answered 503.`),
      ],
    });
  },
);

/** A login role of its own with `grants` on this suite's schema, closed by `end`. */
async function roleWith(grants: string) {
  const admin = database();
  const url = new URL(isolated.url);
  const schema = url.searchParams.get("search_path") ?? "";
  const role = "fitness_raise_" + crypto.randomUUID().replaceAll("-", "");
  await admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'synthetic'`);
  await admin.unsafe(
    `GRANT USAGE ON SCHEMA ${schema} TO ${role}; ${grants.replaceAll("ROLE", role)}`,
  );
  url.username = role;
  url.password = "synthetic";
  const sql = postgres(url.href, {
    max: 2,
    prepare: false,
    onnotice: () => undefined,
  });
  return {
    sql,
    async end() {
      await sql.end();
      await admin.unsafe(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    },
  };
}
const runtimeGrants =
  "GRANT SELECT, UPDATE (singleton) ON fitness_records_contract TO ROLE; GRANT SELECT, INSERT, DELETE ON fitness_photos TO ROLE; GRANT SELECT, INSERT, UPDATE ON fitness_health_samples TO ROLE; GRANT SELECT, INSERT, UPDATE ON fitness_accounts, fitness_illustration_reports TO ROLE; GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_records, fitness_operations, fitness_plan_proposals, fitness_pending_photo_deletions TO ROLE; GRANT SELECT, INSERT ON fitness_photo_bucket TO ROLE";

/** A pool whose search_path puts `first` before this suite's schema. */
function pathFirst(first: string) {
  const target = new URL(isolated.databaseUrl);
  return postgres(target.href, {
    max: 3,
    prepare: false,
    onnotice: () => undefined,
    connection: { search_path: `${first}, ${suiteSchema()}` },
  });
}
/** The objects in `schema`, by name and kind. */
async function objectsIn(schema: string) {
  return (
    await database()`
      SELECT c.relname AS name, c.relkind AS kind
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schema} AND c.relkind IN ('r', 'v')
      ORDER BY c.relname`
  ).map((row) => `${String(row.name)}:${String(row.kind)}`);
}

test.skipIf(!configured)(
  "a raise changes only Fitness's schema, whatever the operator's search_path",
  async () => {
    const copies = "fitness_copies_" + crypto.randomUUID().replaceAll("-", "");
    const empty = "fitness_empty_" + crypto.randomUUID().replaceAll("-", "");
    const admin = database();
    await admin.unsafe(`CREATE SCHEMA ${copies}; CREATE SCHEMA ${empty}`);
    try {
      // Copies of the records tables, with no stored contract or guard, in
      // a schema earlier on the operator's path.
      for (const table of guardedTables)
        await admin.unsafe(`CREATE TABLE ${copies}.${table} (owner_id text)`);
      const before = await objectsIn(copies);
      for (const first of [copies, empty]) {
        await resetStoredContract();
        const sql = pathFirst(first);
        try {
          expect((await raiseWith(raiseArgs(), real, { sql })).code).toBe(0);
        } finally {
          await sql.end();
        }
        expect(await storedNumber()).toBe(5);
      }
      // Nothing outside Fitness's schema changed.
      expect(await objectsIn(copies)).toEqual(before);
      expect(await objectsIn(empty)).toEqual([]);
      const [made] = await admin`
        SELECT count(*)::int AS functions FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN (${copies}, ${empty})`;
      expect(made?.functions).toBe(0);
    } finally {
      await admin.unsafe(
        `DROP SCHEMA ${copies} CASCADE; DROP SCHEMA ${empty} CASCADE`,
      );
    }
  },
);

test.skipIf(!configured)(
  "a sample from another schema refuses the raise before it commits",
  async () => {
    const result = await raiseWith(raiseArgs(), (call) =>
      call === 3
        ? range(5, 4, undefined, { schema: "fitness_elsewhere" })
        : real(),
    );
    expect(result).toEqual({
      code: 1,
      calls: 4,
      lines: [
        "Fitness stores records contract 4.",
        reports(4),
        testflightLine,
        reports(4),
        reports(4, 5),
        otherSchema,
        "That sample was taken with the raise ready to commit. The stored contract is unchanged.",
        ...ending(4),
      ],
    });
    expect(await storedNumber()).toBe(4);
  },
);

test.skipIf(!configured)(
  "earlier code on a role with only the grants it needs keeps saving under the guard at contract 4, and is refused after a raise",
  async () => {
    // Reading the stored contract is the one grant the guard needs.
    const role = await roleWith(
      "GRANT SELECT ON fitness_records_contract, fitness_account_deletions TO ROLE; GRANT SELECT, INSERT, UPDATE ON fitness_accounts TO ROLE; GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_records, fitness_operations, fitness_plan_proposals TO ROLE",
    );
    earlierDatabase.setDatabaseForTests(role.sql);
    try {
      const saved = await earlier.saveRecord(owner, {
        ...change(0, defaultSettings("2026-11-01", timezone)),
      });
      expect(saved.status).toBe("saved");
      expect(await raiseWith(raiseArgs(), real)).toMatchObject({ code: 0 });
      const before = await ownerRows();
      await expect(
        earlier.saveRecord(owner, {
          ...change(1, defaultSettings("2026-11-02", timezone)),
          operationId: crypto.randomUUID(),
        }),
      ).rejects.toThrow(guarded);
      expect(await ownerRows()).toEqual(before);
    } finally {
      earlierDatabase.setDatabaseForTests(isolated.pool());
      await role.end();
    }
  },
);

/**
 * A schema holding a whole Fitness installation, with a stored contract,
 * accounts, deletions, enrollment and records tables.
 */
async function shadowInstallation() {
  const shadow = "fitness_shadow_" + crypto.randomUUID().replaceAll("-", "");
  const admin = database();
  await admin.unsafe(`CREATE SCHEMA ${shadow}`);
  const own = postgres(isolated.databaseUrl, {
    max: 1,
    prepare: false,
    onnotice: () => undefined,
    connection: { search_path: shadow },
  });
  try {
    await applySchema(own);
  } finally {
    await own.end();
  }
  return shadow;
}
/** A pool of one connection whose search_path is `path`. */
const backend = (path: string) =>
  postgres(isolated.databaseUrl, {
    max: 1,
    prepare: false,
    onnotice: () => undefined,
    connection: { search_path: path },
  });
/** Runs `task` with the app's pool on `pool`, in this suite's schema. */
const through = async <T>(
  pool: ReturnType<typeof database>,
  task: () => Promise<T>,
) => {
  setDatabaseForTests(pool, suiteSchema());
  try {
    return await task();
  } finally {
    setDatabaseForTests(isolated.pool());
  }
};
/** Rows `sql` finds in its connection's temporary `table`. */
const temporaryRows = async (sql: ReturnType<typeof database>, table: string) =>
  Number(
    (await sql.unsafe(`SELECT count(*)::int AS rows FROM pg_temp.${table}`))[0]
      ?.rows,
  );
/** Temporary copies of Fitness's tables on `sql`'s one connection. */
const temporaryCopies = (sql: ReturnType<typeof database>, tables: string[]) =>
  sql.unsafe(
    tables
      .map(
        (table) =>
          `CREATE TEMP TABLE ${table} (LIKE ${suiteSchema()}.${table} INCLUDING ALL)`,
      )
      .join(";"),
  );

test.skipIf(!configured)(
  "every transaction uses Fitness's schema, whatever each connection's search_path or temporary tables",
  async () => {
    const admin = database();
    const suite = suiteSchema();
    const shadow = await shadowInstallation();
    // Three backends, each finding other tables first: a whole Fitness
    // installation earlier on its search_path, temporary tables, which
    // Postgres searches first unless the path puts them last, and a path
    // without Fitness's schema at all.
    const shadowed = pathFirst(shadow);
    const temporary = backend(suite);
    const elsewhere = backend(shadow);
    const backends = [shadowed, temporary, elsewhere];
    // A temporary stored contract newer than this deployment understands,
    // and temporary tables for accounts, records and enrollment.
    await temporaryCopies(temporary, [
      "fitness_records_contract",
      "fitness_accounts",
      "fitness_records",
      "fitness_operations",
      "fitness_device_sequences",
    ]);
    await temporary`INSERT INTO pg_temp.fitness_records_contract(singleton, contract) VALUES (true, 6)`;
    let day = 10;
    // One weigh-in a day, so each is a new record.
    const weighIn = (reader?: number) =>
      saveRecord(
        owner,
        {
          operationId: crypto.randomUUID(),
          id: crypto.randomUUID(),
          revision: 0,
          data: { kind: "weight", date: `2026-11-${day++}`, kg: 80 },
        },
        reader,
      );
    const count = async (table: string) =>
      Number(
        (
          await admin.unsafe(
            `SELECT count(*)::int AS rows FROM ${table} WHERE owner_id = $1`,
            [owner],
          )
        )[0]?.rows,
      );
    try {
      await saveRecord(
        owner,
        change(0, defaultSettings("2026-11-01", timezone)),
      );
      let saved = 1;
      for (const pool of backends)
        await through(pool, async () => {
          // The settings and each weigh-in saved through earlier backends.
          expect(await loadRecords(owner)).toHaveLength(saved++);
          expect((await weighIn()).status).toBe("saved");
          expect(await claimSequence(owner, crypto.randomUUID(), 1)).toBe(true);
          expect(await (await handleContractStatus()).json()).toMatchObject({
            schema: suite,
            minimum: 4,
          });
        });
      expect(await count(`${suite}.fitness_records`)).toBe(4);
      expect(await count(`${suite}.fitness_device_sequences`)).toBe(3);
      for (const table of [
        "fitness_accounts",
        "fitness_records",
        "fitness_device_sequences",
      ]) {
        expect(await count(`${shadow}.${table}`)).toBe(0);
        expect(await temporaryRows(temporary, table)).toBe(0);
      }
      // A raise run on a backend with the shadow installation first, with
      // production answering on another.
      expect(
        (
          await raiseWith(
            raiseArgs(),
            () => through(temporary, () => handleContractStatus()),
            { sql: shadowed },
          )
        ).code,
      ).toBe(0);
      expect(await storedNumber()).toBe(5);
      const [shadowContract] = await admin.unsafe(
        `SELECT contract FROM ${shadow}.fitness_records_contract`,
      );
      expect(shadowContract?.contract).toBe(4);
      for (const pool of backends)
        await through(pool, async () => {
          expect((await loadServed(owner, 5)).records).toHaveLength(saved++);
          expect((await weighIn(5)).status).toBe("saved");
          expect(await (await handleContractStatus()).json()).toMatchObject({
            schema: suite,
            minimum: 5,
          });
        });
      expect(await count(`${suite}.fitness_records`)).toBe(7);
      expect(await count(`${shadow}.fitness_records`)).toBe(0);
      expect(await temporaryRows(temporary, "fitness_records")).toBe(0);
    } finally {
      for (const pool of backends) await pool.end();
      await admin.unsafe(`DROP SCHEMA ${shadow} CASCADE`);
    }
  },
);

test.skipIf(!configured)(
  "a load or save whose table is missing, or whose schema the role can't use, fails and commits nothing, whatever temporary copies its connection holds",
  async () => {
    const admin = database();
    const suite = suiteSchema();
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const before = await ownerRows();
    const save = () =>
      saveRecord(owner, {
        operationId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 0,
        data: { kind: "weight", date: "2026-11-20", kg: 80 },
      });
    const copies = [
      "fitness_accounts",
      "fitness_records",
      "fitness_operations",
    ];
    // The records table renamed away, with temporary copies on the
    // connection that loads and saves.
    const temporary = backend(suite);
    try {
      await temporaryCopies(temporary, copies);
      await admin.unsafe(
        `ALTER TABLE ${suite}.fitness_records RENAME TO fitness_records_away`,
      );
      await through(temporary, async () => {
        await expect(loadRecords(owner)).rejects.toThrow(/does not exist/);
        await expect(save()).rejects.toThrow(/does not exist/);
      });
      for (const table of copies)
        expect(await temporaryRows(temporary, table)).toBe(0);
    } finally {
      await admin
        .unsafe(
          `ALTER TABLE ${suite}.fitness_records_away RENAME TO fitness_records`,
        )
        .catch(() => undefined);
      await temporary.end();
    }
    expect(await ownerRows()).toEqual(before);

    // A role that may use the tables but not the schema, with temporary
    // copies of its own.
    const role = await roleWith(runtimeGrants);
    const name = String(role.sql.options.user);
    const url = new URL(isolated.url);
    url.username = name;
    url.password = "synthetic";
    const own = postgres(url.href, {
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    });
    try {
      await temporaryCopies(own, copies);
      await admin.unsafe(`REVOKE USAGE ON SCHEMA ${suite} FROM ${name}`);
      await through(own, async () => {
        await expect(loadRecords(owner)).rejects.toThrow(/permission denied/);
        await expect(save()).rejects.toThrow(/permission denied/);
      });
      for (const table of copies)
        expect(await temporaryRows(own, table)).toBe(0);
    } finally {
      await own.end();
      await role.end();
    }
    expect(await ownerRows()).toEqual(before);
  },
);

test.skipIf(!configured)(
  "each load, save and contract reply pins the search_path and declares its contract first in its transaction",
  async () => {
    const statements: string[] = [];
    const counted = postgres(isolated.url, {
      max: 1,
      prepare: false,
      fetch_types: false,
      onnotice: () => undefined,
      debug: (_connection, query) => {
        statements.push(query.trim());
      },
    });
    setDatabaseForTests(counted);
    try {
      await saveRecord(
        owner,
        change(0, defaultSettings("2026-11-01", timezone)),
      );
      await loadServed(owner, 5);
      expect((await handleContractStatus()).status).toBe(200);
    } finally {
      setDatabaseForTests(isolated.pool());
      await counted.end();
    }
    const pin = `SET LOCAL search_path TO "${suiteSchema()}", pg_catalog, pg_temp`;
    const declare = `SELECT set_config('fitness.contract', '${appContract}', true)`;
    const begins = statements.flatMap((statement, index) =>
      /^begin\b/i.test(statement)
        ? [[statements[index + 1], statements[index + 2]]]
        : [],
    );
    expect(begins).toEqual([
      [pin, declare],
      [pin, declare],
      [pin, declare],
    ]);
  },
);

test.skipIf(!configured)(
  "production configured for another schema of the database refuses the raise",
  async () => {
    const admin = database();
    const shadow = await shadowInstallation();
    try {
      // A copy of the stored contract, identity included, in another schema
      // that production is configured to read.
      await rewriteContractForTests(
        admin,
        (tx) =>
          tx.unsafe(
            `UPDATE ${shadow}.fitness_records_contract SET database_id = (SELECT database_id FROM ${suiteSchema()}.fitness_records_contract)`,
          ),
        `${shadow}.fitness_records_contract`,
      );
      const production = async () => {
        setDatabaseForTests(isolated.pool(), shadow);
        try {
          return await handleContractStatus();
        } finally {
          setDatabaseForTests(isolated.pool());
        }
      };
      expect(await raiseWith(raiseArgs(), production)).toEqual({
        code: 1,
        calls: 2,
        lines: [
          "Fitness stores records contract 4.",
          reports(4),
          otherSchema,
          otherNonce,
          "The stored contract is unchanged.",
          ...ending(4, [reports(4), otherSchema, otherNonce]),
        ],
      });
      expect(await storedNumber()).toBe(4);
    } finally {
      await admin.unsafe(`DROP SCHEMA ${shadow} CASCADE`);
    }
  },
);

test.skipIf(!configured)(
  "a raise moves one records contract at a time",
  async () => {
    expect(await raiseWith(raiseArgs("6"), real)).toEqual({
      code: 1,
      calls: 1,
      lines: [
        "Fitness stores records contract 4.",
        "A raise moves one records contract at a time: Fitness stores 4, so the target is 5.",
        "The stored contract is unchanged.",
        ...ending(4),
      ],
    });
    expect(await storedNumber()).toBe(4);
  },
);

test.skipIf(!configured)(
  "after a raise, a rollback to the release before it reads as older code in the final facts",
  async () => {
    // The base deployment answers with only these fields.
    const base = async () =>
      Response.json({
        highest: 5,
        minimum: 5,
        deployment: "dpl_base",
        database: await databaseId(),
      });
    const result = await raiseWith(raiseArgs(), (call) =>
      call === 4 ? base() : real(),
    );
    expect(result.code).toBe(1);
    expect(result.lines.slice(-7)).toEqual([
      "Raised the stored records contract from 4 to 5.",
      ...ending(5, [
        `${contractUrl} reports minimum 5 and highest 5 from deployment dpl_base.`,
        unplaced,
        otherNonce,
      ]),
    ]);
  },
);

test.skipIf(!configured)(
  "db:migrate creates the tables in Fitness's schema, whatever the connection's search_path, and refuses a schema the database lacks",
  async () => {
    const fresh = "fitness_migrate_" + crypto.randomUUID().replaceAll("-", "");
    const missing =
      "fitness_missing_" + crypto.randomUUID().replaceAll("-", "");
    const admin = database();
    await admin.unsafe(`CREATE SCHEMA ${fresh}`);
    // The connection's own search_path names this suite's schema first.
    const migrate = async (schema: string) => {
      const child = Bun.spawn(
        [
          process.execPath,
          new URL("../scripts/migrate.ts", import.meta.url).pathname,
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: isolated.url,
            FITNESS_DATABASE_SCHEMA: schema,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { out: out.trim(), err, code };
    };
    try {
      const suiteBefore = await objectsIn(suiteSchema());
      expect(await migrate(fresh)).toMatchObject({
        out: `Fitness schema ready in ${fresh}.`,
        code: 0,
      });
      expect(await objectsIn(fresh)).toEqual(
        expect.arrayContaining([
          "fitness_accounts:r",
          "fitness_account_deletions:r",
          "fitness_records_contract:r",
          "fitness_records:r",
          "fitness_device_enrollments:r",
        ]),
      );
      expect(await objectsIn(suiteSchema())).toEqual(suiteBefore);
      // The deletion trigger's function searches pg_catalog first, whatever
      // the migration's search_path.
      const [config] = await admin`
        SELECT p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ${fresh} AND p.proname = 'fitness_prevent_deleted_account_insert'`;
      // A new installation starts at contract 4.
      const [fresh4] = await admin.unsafe(
        `SELECT contract FROM ${fresh}.fitness_records_contract`,
      );
      expect(fresh4?.contract).toBe(4);
      expect(config?.proconfig).toEqual(["search_path=pg_catalog, pg_temp"]);
      const refused = await migrate(missing);
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain(
        `The database has no schema named ${missing}. Create it, or set FITNESS_DATABASE_SCHEMA to the schema that holds Fitness's tables.`,
      );
    } finally {
      await admin.unsafe(`DROP SCHEMA ${fresh} CASCADE`);
    }
  },
);

test.skipIf(!configured)(
  "the database pool the raise opens never prints a server notice",
  async () => {
    const admin = database();
    await admin.unsafe(`
      CREATE FUNCTION fitness_notice_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE NOTICE 'synthetic-notice-secret-5v'; RETURN NEW; END $$;
      CREATE TRIGGER fitness_notice_test BEFORE UPDATE ON fitness_records_contract
        FOR EACH ROW EXECUTE FUNCTION fitness_notice_test();`);
    try {
      const child = Bun.spawn(
        [
          process.execPath,
          "-e",
          `const { database } = await import(${JSON.stringify(new URL("../src/server/db.ts", import.meta.url).pathname)});
           const sql = database();
           await sql\`UPDATE fitness_records_contract SET raise_nonce = gen_random_uuid() WHERE singleton\`;
           await sql.end();
           console.log("updated");`,
        ],
        {
          env: { ...process.env, DATABASE_URL: isolated.url },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(code).toBe(0);
      expect(out).toContain("updated");
      expect(out + err).not.toContain("synthetic-notice-secret-5v");
    } finally {
      await admin.unsafe(
        "DROP TRIGGER fitness_notice_test ON fitness_records_contract; DROP FUNCTION fitness_notice_test()",
      );
    }
  },
);

test.skipIf(!configured)(
  "a raise refuses a role with write grants but without ownership before it changes anything",
  async () => {
    const runtime = await roleWith(
      runtimeGrants +
        "; GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_health_samples TO ROLE",
    );
    const nonce = await storedNonce();
    try {
      expect(await raiseWith(raiseArgs(), real, { sql: runtime.sql })).toEqual({
        code: 1,
        calls: 0,
        lines: [
          "Use the database role that owns Fitness's records tables and contract objects, has their required grants, and can create objects in its schema. The stored contract is unchanged.",
          nextSteps,
        ],
      });
      expect(await storedNonce()).toBe(nonce);
      expect(await storedNumber()).toBe(4);
    } finally {
      await runtime.end();
    }
  },
);

test.skipIf(!configured)(
  "a raise refuses an owner who revoked a required write or trigger privilege before replacing the nonce",
  async () => {
    const admin = database();
    const schema = "fitness_owner_" + crypto.randomUUID().replaceAll("-", "");
    const [db] = await admin`SELECT current_database() AS name`;
    const name = String(db?.name);
    const owner = await roleWith(`GRANT CREATE ON DATABASE "${name}" TO ROLE`);
    try {
      await owner.sql.unsafe(`CREATE SCHEMA ${schema}`);
      const pool = new Pool(owner.sql, schema);
      await pool.transaction(async (tx) => {
        await applySchema(tx);
        await tx`UPDATE fitness_records_contract SET raise_nonce=gen_random_uuid() WHERE singleton`;
      });
      const stored = () =>
        pool.transaction(
          (tx) =>
            tx`SELECT contract, raise_nonce FROM fitness_records_contract`,
        );
      const before = await stored();
      for (const [privilege, object] of [
        ["INSERT", "fitness_records"],
        ["TRIGGER", "fitness_records_c5"],
      ]) {
        await pool.transaction(async (tx) => {
          await tx.unsafe(`REVOKE ${privilege} ON ${object} FROM CURRENT_USER`);
        });
        const code = await runRaise(
          pool,
          raiseArgs(),
          {
            get: () =>
              Promise.reject(
                new Error("Preflight must refuse before sampling."),
              ),
            gh: ghFor5(),
          },
          () => undefined,
        );
        expect(code).toBe(1);
        expect(await stored()).toEqual(before);
        await pool.transaction(async (tx) => {
          await tx.unsafe(`GRANT ${privilege} ON ${object} TO CURRENT_USER`);
        });
      }
    } finally {
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await owner.end();
    }
  },
);

test.skipIf(!configured)("a raise never prints what gh printed", async () => {
  const { mkdtemp, writeFile, chmod, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "fitness-gh-"));
  const path = process.env.PATH;
  try {
    const fake = join(directory, "gh");
    await writeFile(
      fake,
      "#!/bin/sh\necho 'https://example.invalid/logs?token=synthetic-token-4k' >&2\nexit 1\n",
    );
    await chmod(fake, 0o755);
    process.env.PATH = `${directory}:${path ?? ""}`;
    const lines: string[] = [];
    const code = await runRaise(
      new Pool(database()),
      raiseArgs(),
      { get: real },
      (line) => void lines.push(line),
    );
    expect(code).toBe(1);
    expect(lines).toContain(
      "GitHub didn't answer a TestFlight run check (gh exited 1).",
    );
    expect(lines.join("\n")).not.toContain("synthetic-token-4k");
    expect(lines.join("\n")).not.toContain("example.invalid");
  } finally {
    process.env.PATH = path;
    await rm(directory, { recursive: true, force: true });
  }
});

test.skipIf(!configured)(
  "a raise exits 1 when its final sample, or its arguments or database, fail",
  async () => {
    // Raised, but the final sample answers 503.
    const raised = await raiseWith(raiseArgs(), (call) =>
      call === 4 ? answered(503) : real(),
    );
    expect(raised.code).toBe(1);
    expect(raised.lines.slice(-5)).toEqual([
      "Raised the stored records contract from 4 to 5.",
      ...ending(5, `${contractUrl} answered 503.`),
    ]);
    expect(await minimumAppContract()).toBe(5);
    // Production answering with a lower minimum or highest afterwards.
    for (const [highest, minimum] of [
      [5, 4],
      [4, 4],
    ] as const) {
      const result = await raiseWith(raiseArgs(), () =>
        range(highest, minimum),
      );
      expect(result.code).toBe(1);
      expect(result.lines.at(-3)).toBe(reports(minimum, highest));
    }
    // Arguments are checked before anything else.
    expect(await raiseWith(["5"], real)).toEqual({
      code: 1,
      calls: 0,
      lines: [
        "--testflight-build is missing or isn't a whole number.\nUsage: bun run contract:raise <contract> --testflight-build <number>",
        nextSteps,
      ],
    });
    const unreachable = postgres("postgres://test@127.0.0.1:1/nowhere", {
      max: 1,
      connect_timeout: 1,
      onnotice: () => undefined,
    });
    const offline = await raiseWith(raiseArgs(), real, { sql: unreachable });
    expect(offline.code).toBe(1);
    expect(offline.calls).toBe(0);
    expect(offline.lines).toHaveLength(2);
    // Only the error's code, never its message, which can name the database.
    expect(offline.lines[0]).toBe(
      "The raise stopped with an error (ECONNREFUSED).",
    );
    expect(offline.lines[1]).toBe(nextSteps);
    await unreachable.end();
  },
);

test.skipIf(!configured)(
  "a run that ends while another raise holds the stored contract says so and exits 1",
  async () => {
    // One raise pauses with the stored contract held, just before it
    // commits.
    const committing = gate();
    const first = raiseWith(raiseArgs(), async (call) => {
      if (call === 3) {
        committing.reached();
        await committing.held;
      }
      return real();
    });
    await committing.at;
    // A run meanwhile can't store its nonce on the held row, still reads
    // 4, and says another raise holds it.
    const refused = await raiseWith(raiseArgs(), real, {
      gh: github([], {}).gh,
      retry: { attempts: 2, lockTimeoutMs: 100, wait: () => Promise.resolve() },
    });
    expect(refused).toEqual({
      code: 1,
      calls: 0,
      lines: [
        "The stored contract or the records tables stayed in use through 2 attempts. The stored contract is unchanged.",
        "Fitness stores records contract 4.",
        "Another raise holds the stored records contract.",
        nextSteps,
      ],
    });
    committing.release();
    expect((await first).code).toBe(0);
  },
);

test.skipIf(!configured)(
  "the final decision reads the stored contract on both sides of its sample",
  async () => {
    // The final sample answers late, from before another raise stored a
    // higher contract.
    const result = await raiseWith(raiseArgs(), async (call) => {
      if (call !== 4) return real();
      const stale = await range(5, 5);
      await storeContractForTests(6);
      return stale;
    });
    expect(result.code).toBe(1);
    expect(result.lines.slice(-5)).toEqual([
      "Raised the stored records contract from 4 to 5.",
      ...ending(5, reports(5, 5), 6),
    ]);
  },
);

test.skipIf(!configured)(
  "two raises at once, each on its own connections, raise the contract once, and only the run whose nonce production reports succeeds",
  async () => {
    const pools = [0, 1].map(() =>
      postgres(isolated.url, {
        max: 3,
        prepare: false,
        onnotice: () => undefined,
      }),
    );
    // The first run passes its first sample and waits at GitHub; the
    // second then stores its own nonce, passes its first sample and waits
    // too. Then both go on.
    const checked = [gate(), gate()];
    let started = 0;
    const run = (index: number) => {
      const lines: string[] = [];
      return runRaise(
        new Pool(pools[index] ?? database()),
        raiseArgs(),
        {
          get: real,
          gh: async (path: string, raw?: boolean) => {
            if (path.includes("/runs?")) {
              started += 1;
              checked[index]?.reached();
              await checked[index]?.held;
            }
            return ghFor5()(path, raw);
          },
          retry: { lockTimeoutMs: 200, wait: () => Promise.resolve() },
        },
        (line) => void lines.push(line),
      ).then((code) => ({ code, lines }));
    };
    const first = run(0);
    await checked[0]?.at;
    const second = run(1);
    await checked[1]?.at;
    expect(started).toBe(2);
    for (const each of checked) each.release();
    const both = Promise.all([first, second]);
    const results = await both;
    await Promise.all(pools.map((sql) => sql.end()));
    // The later nonce replaced the earlier one, so the earlier run's next
    // sample doesn't show it and that run changes nothing.
    expect(results.map((result) => result.code).sort()).toEqual([0, 1]);
    const all = results.flatMap((result) => result.lines);
    expect(
      all.filter(
        (line) => line === "Raised the stored records contract from 4 to 5.",
      ),
    ).toHaveLength(1);
    expect(all).toContain(otherNonce);
    const [passed, stopped] = [...results].sort((a, b) => a.code - b.code);
    expect(passed?.lines.slice(-4)).toEqual(ending(5));
    // How the stopped run ends depends on how far the other has got.
    expect(stopped?.code).toBe(1);
    expect(stopped?.lines).toContain(otherNonce);
    expect(stopped?.lines.at(-1)).toBe(nextSteps);
    expect(await storedNumber()).toBe(5);
    expect(await minimumAppContract()).toBe(5);
  },
);

test.skipIf(!configured)(
  "a raise runs every statement in a transaction that pins the search_path and declares its contract first",
  async () => {
    // Every statement the raise sends, by connection: each is inside a
    // transaction whose first statement pins the search_path, and none
    // sets session state.
    const statements: { connection: number; query: string }[] = [];
    const sql = postgres(isolated.url, {
      max: 3,
      prepare: false,
      onnotice: () => undefined,
      debug: (connection, query) =>
        void statements.push({ connection, query: query.trim() }),
    });
    const { code } = await raiseWith(raiseArgs(), real, { sql });
    await sql.end();
    expect(code).toBe(0);
    expect(statements.length).toBeGreaterThan(0);
    const pin = `SET LOCAL search_path TO "${suiteSchema()}", pg_catalog, pg_temp`;
    const declare = `SELECT set_config('fitness.contract', '${appContract}', true)`;
    const open = new Map<number, "begun" | "pinned" | "declared" | undefined>();
    for (const { connection, query } of statements) {
      const lower = query.toLowerCase();
      expect(lower).not.toMatch(
        /^(set (?!local)|reset|listen|prepare|discard)|pg_advisory/,
      );
      if (lower === "begin") {
        expect(open.get(connection)).toBeUndefined();
        open.set(connection, "begun");
        continue;
      }
      if (open.get(connection) === "begun") {
        expect(query).toBe(pin);
        open.set(connection, "pinned");
        continue;
      }
      if (open.get(connection) === "pinned") {
        expect(query).toBe(declare);
        open.set(connection, "declared");
        continue;
      }
      expect(open.get(connection)).toBe("declared");
      if (lower === "commit" || lower === "rollback")
        open.set(connection, undefined);
    }
  },
);
