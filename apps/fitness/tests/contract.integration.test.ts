import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { isolatedSchema } from "./isolated-schema";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
// This suite changes the stored contract, so it runs in a schema of its own.
const isolated = isolatedSchema("fitness_contract");
const { database } = await import("../src/server/db");
const { ReaderOutdated, handleContractStatus, minimumAppContract } =
  await import("../src/server/contract");
const { StoreRuleError, loadServed, saveRecord } =
  await import("../src/server/store");
const { raiseContract, raiseStored, RaiseRefused } =
  await import("../scripts/contract-raise");
const { defaultSettings, settingsId } =
  await import("@bent/fitness-contracts/domain");
const { storeContractForTests } = await import("./stored-contract");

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
  "each deployment serves the stored contract within the range it handles",
  async () => {
    expect(await minimumAppContract()).toBe(4);
    await storeContractForTests(1);
    expect(await minimumAppContract()).toBe(4);
    await storeContractForTests(5);
    expect(await minimumAppContract()).toBe(5);
    // A contract a later release stored is served as the highest this one
    // understands.
    await storeContractForTests(9);
    expect(await minimumAppContract()).toBe(5);
    const reply = await handleContractStatus();
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(await reply.json()).toEqual({ highest: 5, minimum: 5 });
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
  "the raise command never lowers the contract and checks production and TestFlight first",
  async () => {
    const refuse = () => Promise.reject(new Error("Not checked"));
    const ready = {
      get: () => Promise.resolve(Response.json({ highest: 6, minimum: 4 })),
      gh: (path: string) =>
        Promise.resolve(
          path.includes("/runs?")
            ? JSON.stringify({
                workflow_runs: [
                  {
                    id: 1,
                    head_sha: "a".repeat(40),
                    head_branch: "main",
                    event: "workflow_dispatch",
                    status: "completed",
                    conclusion: "success",
                    html_url:
                      "https://github.com/bentbrain/bent-mono/actions/runs/1",
                  },
                ],
              })
            : path.includes("/compare/")
              ? JSON.stringify({ status: "identical" })
              : "export const appContract = 6;\n",
        ),
    };
    // Production that doesn't understand the target leaves the contract as it was.
    await expect(
      raiseContract(database(), ["5", "--testflight-build", "15"], {
        get: () => Promise.resolve(Response.json({ highest: 4, minimum: 4 })),
        gh: refuse,
      }),
    ).rejects.toThrow(RaiseRefused);
    expect(await minimumAppContract()).toBe(4);
    // Without a TestFlight release that declares it, neither.
    await expect(
      raiseContract(database(), ["5", "--testflight-build", "15"], {
        get: ready.get,
        gh: (path) =>
          path.includes("/runs?")
            ? Promise.resolve(JSON.stringify({ workflow_runs: [] }))
            : refuse(),
      }),
    ).rejects.toThrow("Release that build to TestFlight first.");
    expect(await minimumAppContract()).toBe(4);

    expect(
      await raiseContract(database(), ["5", "--testflight-build", "15"], ready),
    ).toStartWith("Raised the records contract from 4 to 5.");
    const [row] =
      await database()`SELECT contract, testflight_build FROM fitness_records_contract`;
    expect(row).toEqual({ contract: 5, testflight_build: 15 });
    // Asking for the same or a lower contract changes nothing and checks nothing.
    for (const target of ["5", "4", "2"])
      expect(
        await raiseContract(database(), [target, "--testflight-build", "9"], {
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
