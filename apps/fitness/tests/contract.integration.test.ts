import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import postgres from "postgres";
import { isolatedSchema } from "./isolated-schema";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
// This suite changes the stored contract, so it runs in a schema of its own.
const isolated = isolatedSchema("fitness_contract");
const { database, setDatabaseForTests } = await import("../src/server/db");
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
const { defaultSettings, settingsId } =
  await import("@bent/fitness-contracts/domain");
const { forgetContractForTests, storeContractForTests } =
  await import("./stored-contract");
const currentSchema = new URL("../schema.sql", import.meta.url);

const owner = "integration:" + crypto.randomUUID();
const timezone = "Australia/Brisbane";

beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  await database().unsafe(await Bun.file(currentSchema).text());
});
afterAll(async () => {
  if (!configured) return;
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
/** The identity of the test database, as /api/contract reports it. */
const databaseId = async () =>
  String(
    (await database()`SELECT database_id FROM fitness_records_contract`)[0]
      ?.database_id,
  );
const change = (revision: number, data = withSquat()) => ({
  operationId: crypto.randomUUID(),
  id: settingsId,
  revision,
  data,
});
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
  "/api/contract answers only for a role that can load and save",
  async () => {
    // A schema and role of their own, so the suite's tables keep their grants.
    const suffix = crypto.randomUUID().replaceAll("-", "");
    const schema = "fitness_grants_" + suffix;
    const role = "fitness_grants_" + suffix;
    const connect = (user?: string) => {
      const target = new URL(process.env.FITNESS_TEST_DATABASE_URL ?? "");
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
      await admin.unsafe(await Bun.file(currentSchema).text());
      await admin.unsafe(
        `GRANT USAGE ON SCHEMA ${schema} TO ${role}; GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${role}`,
      );
      setDatabaseForTests(limited);
      // Reading alone isn't enough: every load reads the stored contract
      // FOR SHARE, which needs UPDATE.
      expect(await reply()).toEqual(refused);
      await expect(loadRecords(owner)).rejects.toThrow(/permission denied/);
      await admin.unsafe(`GRANT UPDATE ON fitness_records_contract TO ${role}`);
      expect(await reply()).toEqual(refused);
      await admin.unsafe(
        `GRANT INSERT, UPDATE ON fitness_accounts TO ${role}; GRANT INSERT, UPDATE, DELETE ON fitness_records, fitness_operations, fitness_plan_proposals TO ${role}`,
      );
      expect(await reply()).toMatchObject({
        status: 200,
        body: { highest: 5, minimum: 4 },
      });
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
  "saves that need contract 5 are refused until Fitness stores it, then accepted",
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
    await storeContractForTests(5);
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
    // Authenticated before Fitness stores 5, its export reads the stored
    // contract and is refused before any record is sent.
    await storeContractForTests(5);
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
  "keys, indexes and constraints keep working under the names for contract 5",
  async () => {
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    await storeContractForTests(5);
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
