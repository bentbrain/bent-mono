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
const { github, run, sha, vercelProject } = await import("./raise-fakes");

const owner = "integration:" + crypto.randomUUID();
const timezone = "Australia/Brisbane";

beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  await database().unsafe(
    await Bun.file(new URL("../schema.sql", import.meta.url)).text(),
  );
});
afterAll(async () => {
  if (configured) await isolated.drop();
});
beforeEach(async () => {
  if (!configured) return;
  await storeContractForTests(4);
  const sql = database();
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
  "a raise waits for loads and saves that read the contract before it",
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

    // A save that starts during a raise waits for it, then sees the raise.
    await storeContractForTests(4);
    let commit = () => {};
    const committing = new Promise<void>((resolve) => (commit = resolve));
    let locked = () => {};
    const locking = new Promise<void>((resolve) => (locked = resolve));
    const raising = database().begin(async (sql) => {
      await sql`SELECT contract FROM fitness_records_contract WHERE singleton FOR UPDATE`;
      locked();
      await committing;
      await sql`UPDATE fitness_records_contract SET contract=5 WHERE singleton`;
    });
    await locking;
    const save = saveRecord(owner, change(1), 5);
    expect(await settled(save)).toBe(false);
    commit();
    await raising;
    expect((await save).status).toBe("saved");
  },
);

test.skipIf(!configured)(
  "the raise command never lowers the contract and checks production, TestFlight and Vercel first",
  async () => {
    const refuse = () => Promise.reject(new Error("Not checked"));
    const args = (target: string, build = "15", ...more: string[]) => [
      target,
      "--testflight-build",
      build,
      "--vercel-config",
      "/private/release-config.json",
      ...more,
    ];
    const production =
      (highest: number, deployment = "dpl_production") =>
      () =>
        Promise.resolve(Response.json({ highest, minimum: 4, deployment }));
    const ready = () => ({
      get: production(6),
      gh: github([run(sha("a"), 1)], {
        [sha("a")]: { contract: 6, build: "15", compare: "identical" },
      }).gh,
      vercel: vercelProject().api,
      readConfig: () =>
        Promise.resolve({ teamId: "team_fixture", projectId: "prj_fixture" }),
      log: () => undefined,
    });
    const earlier = [{ uid: "dpl_earlier", created: 1000, state: "READY" }];
    const refusals = [
      // Production that doesn't understand the target.
      { ...ready(), get: production(4), gh: refuse },
      // Production answering from a deployment Vercel doesn't name.
      { ...ready(), get: production(6, "dpl_earlier") },
      // An earlier ready production deployment, without removal.
      { ...ready(), vercel: vercelProject({ others: earlier }).api },
      // The production DATABASE_URL also goes to previews.
      {
        ...ready(),
        vercel: vercelProject({
          databaseTargets: [["production", "preview"]],
        }).api,
      },
      // No TestFlight release that declares it.
      { ...ready(), gh: github([], {}).gh },
    ];
    for (const checks of refusals) {
      await expect(
        raiseContract(database(), args("5"), checks),
      ).rejects.toThrow(RaiseRefused);
      expect(await minimumAppContract()).toBe(4);
    }
    // A build number that release didn't submit.
    await expect(
      raiseContract(database(), args("5", "14"), ready()),
    ).rejects.toThrow("TestFlight build 14 isn't one");
    // Production changing while the stored contract is locked.
    let answers = 0;
    await expect(
      raiseContract(database(), args("5"), {
        ...ready(),
        get: () => {
          answers += 1;
          return production(6, answers > 1 ? "dpl_newer" : "dpl_production")();
        },
      }),
    ).rejects.toThrow("Production changed while the checks ran.");
    expect(await minimumAppContract()).toBe(4);

    // With removal, the earlier deployment goes, then the raise writes
    // while loads wait for it.
    await saveRecord(owner, change(0, defaultSettings("2026-11-01", timezone)));
    let load: Promise<unknown> | undefined;
    let waiting: boolean | undefined;
    const removing = vercelProject({
      others: earlier,
      onCall: async (path, method) => {
        // After the deletion, the project is read once to check the
        // removal, then again under the lock.
        if (method !== "GET" || path !== "/v9/projects/prj_fixture") return;
        const deleted = removing.calls.findIndex((call) =>
          call.startsWith("DELETE"),
        );
        if (deleted === -1 || load) return;
        const reads = removing.calls
          .slice(deleted)
          .filter((call) => call === "GET /v9/projects/prj_fixture").length;
        if (reads < 2) return;
        load = loadServed(owner, 5);
        waiting = !(await settled(load));
      },
    });
    const lines: string[] = [];
    expect(
      await raiseContract(
        database(),
        args("5", "15", "--remove-older-deployments"),
        { ...ready(), vercel: removing.api, log: (line) => lines.push(line) },
      ),
    ).toStartWith("Raised the records contract from 4 to 5.");
    expect(lines).toEqual([
      "Deleting 1 earlier production deployments:",
      "dpl_earlier (created 1970-01-01T00:00:01.000Z)",
    ]);
    expect(removing.calls).toContain("DELETE /v13/deployments/dpl_earlier");
    expect(removing.calls).not.toContain(
      "DELETE /v13/deployments/dpl_production",
    );
    expect(waiting).toBe(true);
    // The load that waited reads the raised contract.
    expect(await load).toMatchObject({ contract: 5 });
    const [row] =
      await database()`SELECT contract, testflight_build FROM fitness_records_contract`;
    expect(row).toEqual({ contract: 5, testflight_build: 15 });
    // Asking for the same or a lower contract changes nothing and checks nothing.
    for (const target of ["5", "4", "2"])
      expect(
        await raiseContract(database(), args(target, "9"), {
          get: refuse,
          gh: refuse,
          vercel: refuse,
          readConfig: refuse,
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
