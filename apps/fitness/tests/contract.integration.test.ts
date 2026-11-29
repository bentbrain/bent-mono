import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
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
const { raiseContract, raiseStored, RaiseRefused } =
  await import("../scripts/contract-raise");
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
    expect(await reply.json()).toEqual({
      highest: 5,
      minimum: 5,
      deployment: null,
    });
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
    expect((await saveRecord(owner, change(1), 5)).status).toBe("saved");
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
  "a raise waits for loads that read the contract before it, and loads during it read the new names",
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

    // Earlier code mid-query holds the records table, so the raise waits
    // after locking the contract. A load that starts meanwhile waits for
    // the raise, then reads the records under their new name.
    await storeContractForTests(4);
    let finish = () => {};
    const finishing = new Promise<void>((resolve) => (finish = resolve));
    let reading2 = () => {};
    const inside = new Promise<void>((resolve) => (reading2 = resolve));
    const older = database().begin(async (sql) => {
      await sql`SELECT 1 FROM fitness_records LIMIT 1`;
      reading2();
      await finishing;
    });
    await inside;
    const raising = raiseStored(database(), 5, 15);
    expect(await settled(raising)).toBe(false);
    const during = loadServed(owner, 5);
    expect(await settled(during)).toBe(false);
    finish();
    await older;
    expect(await raising).toEqual({ before: 4, after: 5 });
    const served = await during;
    expect(served.contract).toBe(5);
    expect(served.records.map((r) => r.id)).toEqual([settingsId]);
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

test.skipIf(!configured)(
  "the raise command never lowers the contract, checks production and TestFlight before locking, and reads production afterwards",
  async () => {
    const refuse = () => Promise.reject(new Error("Not checked"));
    const args = (target: string, build = "15") => [
      target,
      "--testflight-build",
      build,
    ];
    // Production answers the minimum the database it uses stores.
    const production =
      (highest: number, minimum = () => 4) =>
      () =>
        Promise.resolve(
          Response.json({ highest, minimum: minimum(), deployment: null }),
        );
    const ready = (minimum = () => 4) => ({
      get: production(6, minimum),
      gh: github([run(sha("a"), 1)], {
        [sha("a")]: { contract: 6, build: "15", compare: "identical" },
      }).gh,
    });
    // Production that doesn't understand the target.
    await expect(
      raiseContract(database(), args("5"), { ...ready(), get: production(4) }),
    ).rejects.toThrow(RaiseRefused);
    // No TestFlight release that declares it.
    await expect(
      raiseContract(database(), args("5"), {
        ...ready(),
        gh: github([], {}).gh,
      }),
    ).rejects.toThrow("Release that build to TestFlight first.");
    // A build number that release didn't submit.
    await expect(
      raiseContract(database(), args("5", "14"), ready()),
    ).rejects.toThrow("TestFlight build 14 isn't one");
    expect(await minimumAppContract()).toBe(4);

    // When production still reports the earlier minimum afterwards, the
    // database raised may not be production's.
    const unchanged = await raiseContract(database(), args("5"), ready());
    expect(unchanged).toStartWith("Raised the records contract from 4 to 5.");
    expect(unchanged).toContain(
      "doesn't report records contract 5 yet (it reports 4). The database this command raised may not be production's",
    );
    // When it reports the new minimum, the raise says so.
    await storeContractForTests(4);
    let reads = 0;
    const confirmed = await raiseContract(
      database(),
      args("5"),
      ready(() => (++reads > 1 ? 5 : 4)),
    );
    expect(reads).toBe(2);
    expect(confirmed).toContain(
      "https://fitness.bent.build now serves records contract 5 and up.",
    );
    expect(confirmed).toContain("Release forward");
    const [row] =
      await database()`SELECT contract, testflight_build FROM fitness_records_contract`;
    expect(row).toEqual({ contract: 5, testflight_build: 15 });
    // Asking for the same or a lower contract changes nothing and checks nothing.
    for (const target of ["5", "4", "2"])
      expect(
        await raiseContract(database(), args(target, "9"), {
          get: refuse,
          gh: refuse,
        }),
      ).toBe("Fitness already stores records contract 5. Nothing changed.");
    expect(await raiseStored(database(), 4, 9)).toEqual({
      before: 5,
      after: 5,
    });
    const [after] =
      await database()`SELECT contract, testflight_build FROM fitness_records_contract`;
    expect(after).toEqual({ contract: 5, testflight_build: 15 });
  },
);
