import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import postgres from "postgres";
import { isolatedSchema } from "./isolated-schema";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
// This suite changes the stored contract, so it runs in a schema of its own.
const isolated = isolatedSchema("fitness_contract");
const { database } = await import("../src/server/db");
const {
  ContractAhead,
  ContractUnavailable,
  ReaderOutdated,
  handleContractStatus,
  minimumAppContract,
} = await import("../src/server/contract");
const { StoreRuleError, loadRecords, loadServed, saveRecord } =
  await import("../src/server/store");
const { exportResponse } = await import("../src/server/export");
const { nextSteps, raiseStored, runRaise } =
  await import("../scripts/contract-raise");
const { lockBusy } = await import("../src/server/fence");
const { defaultSettings, settingsId } =
  await import("@bent/fitness-contracts/domain");
const { forgetContractForTests, storeContractForTests } =
  await import("./stored-contract");
const { github, run, sha } = await import("./raise-fakes");
// Fitness from before records contract 5, as main had it: its own store,
// database pool and schema.
const earlier = await import("./fixtures/contract-4/store");
const earlierDatabase = await import("./fixtures/contract-4/db");
const earlierSchema = new URL(
  "./fixtures/contract-4/schema.sql",
  import.meta.url,
);
const currentSchema = new URL("../schema.sql", import.meta.url);
const fenced = /Fitness has been updated to records contract 5/;

const owner = "integration:" + crypto.randomUUID();
const timezone = "Australia/Brisbane";

beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  earlierDatabase.setDatabaseForTests(isolated.pool());
  await database().unsafe(await Bun.file(currentSchema).text());
});
afterAll(async () => {
  if (!configured) return;
  earlierDatabase.resetDatabaseForTests();
  await isolated.drop();
});
beforeEach(async () => {
  if (!configured) return;
  await storeContractForTests(4);
  const sql = database();
  await sql`DELETE FROM fitness_plan_proposals WHERE owner_id=${owner}`;
  await sql`DELETE FROM fitness_operations WHERE owner_id=${owner}`;
  await sql`DELETE FROM fitness_records WHERE owner_id=${owner}`;
});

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
      highest: 5,
      minimum: 5,
      deployment: null,
      database: await databaseId(),
    });
    expect(await databaseId()).toMatch(/^[0-9a-f-]{36}$/);
  },
);

test.skipIf(!configured)(
  "a deployment refuses records when Fitness stores a newer contract than it understands",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await storeContractForTests(6);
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
      await database().unsafe(await Bun.file(currentSchema).text());
    }
    expect((await handleContractStatus()).status).toBe(200);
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
    const raised = await raiseStored(database(), 5, 15);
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
  "a raise waits for loads that read the contract before it, and loads after it read the new names",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let read = () => {};
    const reading = new Promise<void>((resolve) => (read = resolve));
    // A load that has checked the contract and not yet committed.
    const load = database().begin(async (sql) => {
      const contract = await minimumAppContract(sql);
      read();
      await held;
      return contract;
    });
    await reading;
    const raise = raiseStored(database(), 5, 15);
    expect(await settled(raise)).toBe(false);
    release();
    expect(await load).toBe(4);
    expect(await raise).toEqual({ before: 4, after: 5 });

    // Earlier code mid-query holds the records table. The raise doesn't
    // wait holding the contract's lock: it rolls back and tries again, so
    // this code's loads carry on meanwhile, and read the new names after.
    await storeContractForTests(4);
    const older = gate();
    const query = database().begin(async (sql) => {
      await sql`SELECT 1 FROM fitness_records LIMIT 1`;
      older.reached();
      await older.held;
    });
    await older.at;
    const raising = raiseStored(database(), 5, 15);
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
  "a raise waits out earlier code's saves and proposal decisions in flight without a deadlock",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const sql = database();
    const missing = crypto.randomUUID();
    // Main's save locks the account, reads its receipts, then its records.
    const saving = gate();
    const save = sql.begin(async (tx) => {
      await tx`INSERT INTO fitness_accounts(owner_id) VALUES(${owner}) ON CONFLICT DO NOTHING`;
      await tx`SELECT owner_id FROM fitness_accounts WHERE owner_id=${owner} FOR UPDATE`;
      await tx`SELECT fingerprint, result FROM fitness_operations WHERE owner_id=${owner} AND id=${missing}`;
      saving.reached();
      await saving.held;
      await tx`SELECT id,revision,data,updated_at,deleted FROM fitness_records WHERE owner_id=${owner} AND id=${missing}`;
      return "saved";
    });
    await saving.at;
    const first = raiseStored(sql, 5, 15);
    expect(await settled(first, 500)).toBe(false);
    saving.release();
    expect(await save).toBe("saved");
    expect(await first).toEqual({ before: 4, after: 5 });

    // Main's proposal decision reads its proposals, then its settings.
    await storeContractForTests(4);
    const deciding = gate();
    const decide = sql.begin(async (tx) => {
      await tx`SELECT owner_id FROM fitness_accounts WHERE owner_id=${owner} FOR UPDATE`;
      await tx`SELECT id FROM fitness_plan_proposals WHERE owner_id=${owner} AND id=${missing}`;
      deciding.reached();
      await deciding.held;
      await tx`SELECT id FROM fitness_records WHERE owner_id=${owner} AND id=${settingsId} AND deleted=false`;
      return "decided";
    });
    await deciding.at;
    const second = raiseStored(sql, 5, 15);
    expect(await settled(second, 500)).toBe(false);
    deciding.release();
    expect(await decide).toBe("decided");
    expect(await second).toEqual({ before: 4, after: 5 });

    // While the tables stay busy, the raise gives up and changes nothing.
    await storeContractForTests(4);
    const busy = gate();
    const holding = sql.begin(async (tx) => {
      await tx`SELECT 1 FROM fitness_plan_proposals LIMIT 1`;
      busy.reached();
      await busy.held;
    });
    await busy.at;
    const pauses: number[] = [];
    await expect(
      raiseStored(sql, 5, 15, {
        attempts: 3,
        wait: async (ms) => void pauses.push(ms),
      }),
    ).rejects.toThrow(
      "The stored contract or the records tables stayed in use through 3 attempts. Nothing changed.",
    );
    expect(pauses).toHaveLength(2);
    busy.release();
    await holding;
    expect(await minimumAppContract()).toBe(4);
    await expect(
      sql`SELECT 1 FROM fitness_records LIMIT 1`,
    ).resolves.toBeDefined();
  },
);

test.skipIf(!configured)(
  "a raise doesn't wait on a load holding the stored contract, and tries again",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    const sql = database();
    // A load that read the stored contract and hasn't finished.
    const loading = gate();
    const load = sql.begin(async (tx) => {
      const contract = await minimumAppContract(tx);
      loading.reached();
      await loading.held;
      return contract;
    });
    await loading.at;
    const pauses: number[] = [];
    await expect(
      raiseStored(sql, 5, 15, {
        attempts: 3,
        wait: async (ms) => void pauses.push(ms),
      }),
    ).rejects.toThrow("stayed in use through 3 attempts");
    expect(pauses).toHaveLength(2);
    // A later attempt gets in once the load ends.
    let attempts = 0;
    const raise = raiseStored(sql, 5, 15, {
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
        database(),
        ["5", "--testflight-build", "15", "--production-frozen"],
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
      "The stored contract or the records tables stayed in use through 2 attempts. Nothing changed.",
      "The stored records contract couldn't be read.",
      "Production uses a different database.",
      "The stored records contract couldn't be read.",
      nextSteps,
    ]);
    await expect(raiseStored(sql, 5, 15, retry)).rejects.toThrow(
      "stayed in use through 2 attempts",
    );
    expect(performance.now() - started).toBeLessThan(5000);
    expect(pauses).toHaveLength(4);
    holding.release();
    await hold;
    expect(await raiseStored(sql, 5, 15, { lockTimeoutMs: 100 })).toEqual({
      before: 4,
      after: 5,
    });
  },
);

test.skipIf(!configured)(
  "main's saves running alongside a raise either finish first or meet the tombstone",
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
    expect(await raiseStored(database(), 5, 15)).toEqual({
      before: 4,
      after: 5,
    });
    stop = true;
    await traffic;
    expect(outcomes.length).toBeGreaterThan(0);
    for (const outcome of outcomes)
      expect(outcome === "saved" || fenced.test(outcome)).toBe(true);
    // None deadlocked, and once the raise commits they meet the tombstone.
    await expect(
      earlier.saveRecord(owner, {
        operationId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 0,
        data: { kind: "weight", date: "2026-11-20", kg: 80 },
      }),
    ).rejects.toThrow(fenced);
  },
);

test.skipIf(!configured)(
  "after a raise, earlier code can't read or write records, receipts or proposals",
  async () => {
    // Earlier code saved and loaded normally before the raise.
    const saved = await earlier.saveRecord(owner, {
      ...change(0, defaultSettings("2026-11-01", timezone)),
    });
    expect(saved.status).toBe("saved");
    expect((await earlier.loadRecords(owner)).map((r) => r.id)).toEqual([
      settingsId,
    ]);
    await raiseStored(database(), 5, 15);

    // Its loads, saves, assistant requests and proposal reads all fail.
    await expect(earlier.loadRecords(owner)).rejects.toThrow(fenced);
    await expect(
      earlier.saveRecord(owner, {
        operationId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 0,
        data: { kind: "weight", date: "2026-11-20", kg: 80 },
      }),
    ).rejects.toThrow(fenced);
    await expect(
      earlier.changeOnce(
        owner,
        { id: crypto.randomUUID(), fingerprint: "synthetic" },
        async () => ({ saved: true }),
      ),
    ).rejects.toThrow(fenced);
    await expect(earlier.pendingProposal(owner)).rejects.toThrow(fenced);

    // Any query on the earlier names fails, whatever it does.
    const sql = database();
    for (const table of [
      "fitness_records",
      "fitness_operations",
      "fitness_plan_proposals",
    ]) {
      await expect(sql`SELECT * FROM ${sql(table)}`).rejects.toThrow(fenced);
      await expect(
        sql`UPDATE ${sql(table)} SET owner_id=owner_id`,
      ).rejects.toThrow(fenced);
      await expect(sql`DELETE FROM ${sql(table)}`).rejects.toThrow(fenced);
    }
    await expect(
      sql`INSERT INTO fitness_records(owner_id,id,revision,data) VALUES(${owner},${crypto.randomUUID()},1,${sql.json({ kind: "weight", date: "2026-11-21", kg: 80 })})`,
    ).rejects.toThrow(fenced);
    await expect(
      sql`INSERT INTO fitness_operations(owner_id,id,fingerprint,result) VALUES(${owner},${crypto.randomUUID()},'x',${sql.json({})})`,
    ).rejects.toThrow(fenced);
    await expect(
      sql`INSERT INTO fitness_plan_proposals(owner_id,id,plan) VALUES(${owner},${crypto.randomUUID()},${sql.json({})})`,
    ).rejects.toThrow(fenced);

    // This code reads and saves the same records under the new names.
    const served = await loadServed(owner, 5);
    expect(served.records.find((r) => r.id === settingsId)?.revision).toBe(1);
    expect((await saveRecord(owner, change(1), 5)).status).toBe("saved");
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
    await raiseStored(database(), 5, 15);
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
  "keys, indexes and constraints keep working under the new names",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await raiseStored(database(), 5, 15);
    const weighIn = (id: string) => ({
      operationId: crypto.randomUUID(),
      id,
      revision: 0,
      data: { kind: "weight" as const, date: "2026-11-20", kg: 80 },
    });
    const first = crypto.randomUUID();
    const request = weighIn(first);
    expect((await saveRecord(owner, request, 5)).status).toBe("saved");
    // One weigh-in a day, through the unique index the table took with it.
    const sql = database();
    await expect(
      sql`INSERT INTO fitness_records_c5(owner_id,id,revision,data) VALUES(${owner},${crypto.randomUUID()},1,${sql.json({ kind: "weight", date: "2026-11-20", kg: 81 })})`,
    ).rejects.toThrow(/fitness_weight_date/);
    // The primary key, the foreign key to the account and the checks too.
    await expect(
      sql`INSERT INTO fitness_records_c5(owner_id,id,revision,data) VALUES(${owner},${first},1,${sql.json({ kind: "run", date: "2026-11-20" })})`,
    ).rejects.toThrow(/duplicate key/);
    await expect(
      sql`INSERT INTO fitness_records_c5(owner_id,id,revision,data) VALUES('integration:nobody',${crypto.randomUUID()},1,${sql.json({ kind: "weight", date: "2026-11-22", kg: 80 })})`,
    ).rejects.toThrow(/foreign key/);
    await expect(
      sql`INSERT INTO fitness_records_c5(owner_id,id,revision,data,deleted) VALUES(${owner},${crypto.randomUUID()},1,NULL,false)`,
    ).rejects.toThrow(/check constraint/);
    await expect(
      sql`INSERT INTO fitness_plan_proposals_c5(owner_id,id,plan) VALUES(${owner},${crypto.randomUUID()},${sql.json({})}), (${owner},${crypto.randomUUID()},${sql.json({})})`,
    ).rejects.toThrow(/fitness_plan_proposal_pending/);
    // A repeated save replays its receipt from the renamed receipts.
    const again = await saveRecord(owner, request, 5);
    expect(again).toMatchObject({
      status: "saved",
      replayed: { current: { id: first, revision: 1 } },
    });
  },
);

test.skipIf(!configured)(
  "schema.sql, the current one or main's, leaves the tombstones in place after a raise",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await raiseStored(database(), 5, 15);
    const sql = database();
    // The current schema creates only the names for the stored contract.
    await sql.begin(async (tx) => {
      await tx.unsafe(await Bun.file(currentSchema).text());
    });
    await sql.begin(async (tx) => {
      await tx.unsafe(await Bun.file(currentSchema).text());
    });
    // Main's schema can't create its indexes on a tombstone, so applying
    // it, as its migrate script does in one transaction, changes nothing.
    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe(await Bun.file(earlierSchema).text());
      }),
    ).rejects.toThrow(/cannot create index on relation "fitness_records"/);
    for (const table of [
      "fitness_records",
      "fitness_operations",
      "fitness_plan_proposals",
    ]) {
      const [row] =
        await sql`SELECT relkind FROM pg_class WHERE oid = to_regclass(${table})`;
      expect(row?.relkind).toBe("v");
      await expect(sql`SELECT * FROM ${sql(table)}`).rejects.toThrow(fenced);
    }
    await expect(earlier.loadRecords(owner)).rejects.toThrow(fenced);
    expect((await loadServed(owner, 5)).records.map((r) => r.id)).toEqual([
      settingsId,
    ]);
  },
);

const frozen = (target = "5", build = "15") => [
  target,
  "--testflight-build",
  build,
  "--production-frozen",
];
const ghFor5 = () =>
  github([run(sha("a"), 1)], {
    [sha("a")]: { contract: 5, build: "15", compare: "identical" },
  }).gh;
const contractUrl = "https://fitness.bent.build/api/contract";
const reports = (minimum: number, highest = 5) =>
  `${contractUrl} reports minimum ${minimum} and highest ${highest}.`;
const testflightLine = `TestFlight build 15 comes from ${sha("a")} (https://github.com/bentbrain/bent-mono/actions/runs/1).`;
/** Runs the raise with production answering `answer(call)`, recording its lines. */
async function raiseWith(
  args: string[],
  answer: (call: number) => Promise<Response>,
  options: {
    gh?: (path: string, raw?: boolean) => Promise<string>;
    sql?: ReturnType<typeof database>;
  } = {},
) {
  const lines: string[] = [];
  let calls = 0;
  const code = await runRaise(
    options.sql ?? database(),
    args,
    { get: () => answer(++calls), gh: options.gh ?? ghFor5() },
    (line) => void lines.push(line),
  );
  return { code, lines, calls };
}
const real = () => handleContractStatus();
const answered = (status: number, body: unknown = { error: "x" }) =>
  Promise.resolve(Response.json(body, { status }));
const relkind = async (table: string) =>
  (
    await database()`SELECT relkind FROM pg_class WHERE oid = to_regclass(${table})`
  )[0]?.relkind;
/** The identity of the database the command raises. */
const databaseId = async () =>
  String(
    (await database()`SELECT database_id FROM fitness_records_contract`)[0]
      ?.database_id,
  );
/** A production reply with a valid range, from this database unless `id` says otherwise. */
const range = async (highest: number, minimum: number, id?: string) =>
  Response.json({
    highest,
    minimum,
    deployment: null,
    database: id ?? (await databaseId()),
  });
/** The facts every run ends with: two reads of the stored contract around one sample. */
const ending = (stored: number, sample = reports(stored), after = stored) => [
  `Fitness stores records contract ${stored}.`,
  sample,
  `After that sample, Fitness stores records contract ${after}.`,
  nextSteps,
];
const elsewhere = "Production uses a different database.";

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
    const result = await raiseWith(frozen(), async (call) => {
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
    await database().unsafe(await Bun.file(currentSchema).text());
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
    expect(await relkind("fitness_records")).toBe("v");

    // Running it again with the stored contract changes nothing and takes
    // one sample.
    expect(await raiseWith(frozen(), real)).toEqual({
      code: 0,
      calls: 1,
      lines: [
        "Fitness stores records contract 5.",
        "Nothing changed.",
        ...ending(5),
      ],
    });
    // A lower target changes nothing either, and the stored contract isn't it.
    expect((await raiseWith(frozen("4"), real)).code).toBe(1);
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
        [before[0], `${contractUrl} answered 503.`, "Nothing changed."],
      ],
      [
        2,
        () => answered(503),
        [
          ...before.slice(0, 3),
          `${contractUrl} answered 503.`,
          "Nothing changed.",
        ],
      ],
      [
        3,
        () => answered(503),
        [
          ...before,
          `${contractUrl} answered 503.`,
          "That sample was taken with the raise ready to commit. Nothing changed.",
        ],
      ],
      // Production serving another minimum than the stored contract, before
      // the lock and with the raise ready to commit.
      [
        1,
        () => range(5, 5),
        [
          before[0],
          reports(5),
          "Production's minimum isn't the stored records contract 4.",
          "Nothing changed.",
        ],
      ],
      [
        3,
        () => range(5, 5),
        [
          ...before,
          reports(5),
          "Production's minimum isn't the stored records contract 4.",
          "That sample was taken with the raise ready to commit. Nothing changed.",
        ],
      ],
    ] as const) {
      await storeContractForTests(4);
      const result = await raiseWith(frozen(), (call) =>
        call === failing ? answer() : real(),
      );
      expect(result).toEqual({
        code: 1,
        calls: failing + 1,
        lines: [...stopped, ...ending(4)],
      });
      expect(await minimumAppContract()).toBe(4);
      expect(await relkind("fitness_records")).toBe("r");
      expect(await relkind("fitness_records_c5")).toBeUndefined();
    }
    // A reply whose minimum is above its highest isn't a valid sample.
    const id = await databaseId();
    expect(
      await raiseWith(frozen(), (call) =>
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
        "Nothing changed.",
        ...ending(4),
      ],
    });
    // Production that doesn't understand the target, and no TestFlight run.
    expect((await raiseWith(frozen(), () => range(4, 4))).lines).toEqual([
      "Fitness stores records contract 4.",
      reports(4, 4),
      "Nothing changed.",
      ...ending(4, reports(4, 4)),
    ]);
    const unreleased = await raiseWith(frozen(), real, {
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
    expect(await raiseWith(frozen(), () => range(5, 5, other))).toEqual({
      code: 1,
      calls: 2,
      lines: [
        "Fitness stores records contract 4.",
        elsewhere,
        "Nothing changed.",
        ...ending(4, elsewhere),
      ],
    });
    expect(await relkind("fitness_records")).toBe("r");
    expect(await relkind("fitness_records_c5")).toBeUndefined();
    // Raised, but the final sample comes from another database.
    const raised = await raiseWith(frozen(), (call) =>
      call === 4 ? range(5, 5, other) : real(),
    );
    expect(raised.code).toBe(1);
    expect(raised.lines.slice(-5)).toEqual([
      "Raised the stored records contract from 4 to 5.",
      ...ending(5, elsewhere),
    ]);
  },
);

test.skipIf(!configured)(
  "a raise exits 1 when its final sample, or its arguments or database, fail",
  async () => {
    // Raised, but the final sample answers 503.
    const raised = await raiseWith(frozen(), (call) =>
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
      const result = await raiseWith(frozen(), () => range(highest, minimum));
      expect(result.code).toBe(1);
      expect(result.lines.at(-3)).toBe(reports(minimum, highest));
    }
    // Arguments are checked before anything else.
    expect(await raiseWith(["5", "--testflight-build", "15"], real)).toEqual({
      code: 1,
      calls: 0,
      lines: [
        "--production-frozen is missing.\nUsage: bun run contract:raise <contract> --testflight-build <number> --production-frozen",
        nextSteps,
      ],
    });
    const unreachable = postgres("postgres://test@127.0.0.1:1/nowhere", {
      max: 1,
      connect_timeout: 1,
      onnotice: () => undefined,
    });
    const offline = await raiseWith(frozen(), real, { sql: unreachable });
    expect(offline.code).toBe(1);
    expect(offline.calls).toBe(0);
    expect(offline.lines).toHaveLength(2);
    expect(offline.lines[0]).toStartWith("The raise stopped with an error:");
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
    const first = raiseWith(frozen(), async (call) => {
      if (call === 3) {
        committing.reached();
        await committing.held;
      }
      return real();
    });
    await committing.at;
    // A run refused meanwhile still reads 4 and sees minimum 4.
    const refused = await raiseWith(frozen(), real, { gh: github([], {}).gh });
    expect(refused).toEqual({
      code: 1,
      calls: 1,
      lines: [
        "Fitness stores records contract 4.",
        reports(4),
        "GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract 5.",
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
    const result = await raiseWith(frozen(), async (call) => {
      if (call !== 4) return real();
      const stale = await range(5, 5);
      await storeContractForTests(6);
      return stale;
    });
    expect(result.code).toBe(1);
    expect(result.lines.slice(-5)).toEqual([
      "Raised the stored records contract from 4 to 5.",
      ...ending(5, reports(5), 6),
    ]);
  },
);

test.skipIf(!configured)(
  "two raises at once, each on its own connections, rename the tables once and both end at contract 5",
  async () => {
    const pools = [0, 1].map(() =>
      postgres(isolated.url, {
        max: 3,
        prepare: false,
        onnotice: () => undefined,
      }),
    );
    // Both pass their checks before either raises.
    const checked = [gate(), gate()];
    let started = 0;
    const both = Promise.all(
      pools.map((sql, index) => {
        const lines: string[] = [];
        return runRaise(
          sql,
          frozen(),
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
      }),
    );
    await Promise.all(checked.map((each) => each.at));
    expect(started).toBe(2);
    for (const each of checked) each.release();
    const results = await both;
    await Promise.all(pools.map((sql) => sql.end()));
    expect(results.map((result) => result.code)).toEqual([0, 0]);
    const all = results.flatMap((result) => result.lines);
    expect(
      all.filter(
        (line) => line === "Raised the stored records contract from 4 to 5.",
      ),
    ).toHaveLength(1);
    expect(all).toContain(
      "Fitness already stored records contract 5. Nothing changed.",
    );
    for (const { lines } of results) expect(lines.slice(-4)).toEqual(ending(5));
    expect(await relkind("fitness_records")).toBe("v");
    expect(await relkind("fitness_records_c5")).toBe("r");
    expect(await minimumAppContract()).toBe(5);
  },
);

test.skipIf(!configured)(
  "a raise's SQL statements set nothing outside a transaction",
  async () => {
    // Every statement the raise sends, by connection: none sets session
    // state, and SET LOCAL appears only inside a transaction.
    const statements: { connection: number; query: string }[] = [];
    const sql = postgres(isolated.url, {
      max: 3,
      prepare: false,
      onnotice: () => undefined,
      debug: (connection, query) =>
        void statements.push({ connection, query: query.trim() }),
    });
    const { code } = await raiseWith(frozen(), real, { sql });
    await sql.end();
    expect(code).toBe(0);
    expect(statements.length).toBeGreaterThan(0);
    const open = new Map<number, boolean>();
    for (const { connection, query } of statements) {
      const lower = query.toLowerCase();
      if (lower === "begin") open.set(connection, true);
      expect(lower).not.toMatch(
        /^(set (?!local)|reset|listen|prepare|discard)|pg_advisory/,
      );
      if (lower.startsWith("set local"))
        expect(open.get(connection)).toBe(true);
      if (lower === "commit" || lower === "rollback")
        open.set(connection, false);
    }
    expect(
      statements.some(({ query }) =>
        query.toLowerCase().startsWith("set local"),
      ),
    ).toBe(true);
  },
);
