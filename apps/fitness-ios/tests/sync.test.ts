import { Database as SQLite } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { openTables, tableStorage } from "../src/data/tables";
import type { Database } from "../src/data/tables";
import { defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import type { Mutation, RecordEntry, SaveResult } from "@bent/fitness-contracts/domain";
import { OfflineError, RejectedChange, SyncEngine } from "../src/data/sync-engine";
import type { Pending, SyncStorage, Transport } from "../src/data/sync-engine";

const owner = "user_synthetic";
const settings = defaultSettings("2026-11-02", "Australia/Brisbane");
const meal = (name: string) => ({ kind: "meal" as const, date: "2026-11-20", name, calories: 400, protein: 20 });

function memoryStorage() {
  const snapshots = new Map<string, RecordEntry[]>();
  const pending = new Map<string, Pending[]>();
  const contracts = new Map<string, number>();
  const storage: SyncStorage = {
    readContract: (o) => contracts.get(o) ?? null,
    readSnapshot: (o) => snapshots.get(o) ?? null,
    writeSnapshot: (o, records, contract, settled = []) => {
      pending.set(
        o,
        (pending.get(o) ?? []).filter((p) => !settled.includes(p.request.operationId)),
      );
      snapshots.set(o, records);
      contracts.set(o, contract);
    },
    readPending: (o) => [...(pending.get(o) ?? [])],
    addPending: (o, item) => void pending.set(o, [...(pending.get(o) ?? []), item]),
    removePending: (o, id) =>
      void pending.set(
        o,
        (pending.get(o) ?? []).filter((p) => p.request.operationId !== id),
      ),
    updatePending: (o, item) =>
      void pending.set(
        o,
        (pending.get(o) ?? []).map((p) => (p.request.operationId === item.request.operationId ? item : p)),
      ),
    acknowledge: (o, id, records) => {
      pending.set(
        o,
        (pending.get(o) ?? []).filter((p) => p.request.operationId !== id),
      );
      snapshots.set(o, records);
    },
  };
  return { storage, snapshots, pending, contracts };
}

/** A synthetic Fitness: records by ID with revisions, and an optional outage. */
function fakeFitness(initial: RecordEntry[] = []) {
  const records = new Map(initial.map((r) => [r.id, r]));
  const saves: Mutation[] = [];
  const state = { offline: false, saves };
  const transport = {
    async load() {
      if (state.offline) throw new OfflineError();
      return { owner, records: [...records.values()] };
    },
    async save(request: Mutation): Promise<SaveResult> {
      if (state.offline) throw new OfflineError();
      state.saves.push(request);
      const current = records.get(request.id) ?? null;
      if ((current?.revision ?? 0) !== request.revision) return { status: "conflict", current };
      if (!request.data) {
        records.delete(request.id);
        return { status: "saved", record: null, first: true };
      }
      const record = {
        id: request.id,
        revision: request.revision + 1,
        data: request.data,
        updatedAt: new Date(0).toISOString(),
      };
      records.set(request.id, record);
      return { status: "saved", record, first: true };
    },
  };
  return { transport, records, state };
}

/**
 * Fitness from before the reply markers: it sends neither, and repeats a
 * change's first reply as it was. `loseNext` drops the next reply after
 * Fitness saved the change.
 */
function withoutMarkers(fitness: ReturnType<typeof fakeFitness>) {
  const save = fitness.transport.save;
  const receipts = new Map<string, SaveResult>();
  let lose = false;
  let saves = 0;
  fitness.transport.save = async (request) => {
    saves += 1;
    const stored = receipts.get(request.operationId);
    if (stored) return stored;
    const result = await save(request);
    const plain: SaveResult = result.status === "saved" ? { status: "saved", record: result.record } : result;
    receipts.set(request.operationId, plain);
    if (lose) {
      lose = false;
      throw new OfflineError();
    }
    return plain;
  };
  return { loseNext: () => void (lose = true), saves: () => saves };
}
/** Fitness's own load, before a test replaced it. */
const loads = new WeakMap<object, Transport["load"]>();
function loadOf(fitness: ReturnType<typeof fakeFitness>) {
  return loads.get(fitness) ?? fitness.transport.load;
}
/** Loads succeed `succeed` times, then the connection drops; returns the count. */
function failAfter(fitness: ReturnType<typeof fakeFitness>, succeed: number) {
  const load = loadOf(fitness);
  loads.set(fitness, load);
  let count = 0;
  fitness.transport.load = async () => {
    if (++count > succeed) throw new OfflineError();
    return load();
  };
  return () => count;
}
/** A change an older build queued, never marked. */
function legacyChange(id: string): Pending {
  return {
    request: { operationId: crypto.randomUUID(), id, revision: 0, data: meal("Oats") },
    at: 1,
  };
}
/** This build's tables on an iPhone where an older build left `queued`. */
function legacyDevice(queued: Pending[]) {
  const sqlite = new SQLite(":memory:");
  sqlite.exec(`
    CREATE TABLE pending (operation_id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL);
    CREATE TABLE snapshots (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
  `);
  for (const item of queued)
    sqlite
      .query("INSERT INTO pending (operation_id, owner, at, item) VALUES (?, ?, ?, ?)")
      .run(item.request.operationId, owner, item.at, JSON.stringify(item));
  const db: Database = {
    execSync: (source) => void sqlite.exec(source),
    runSync: (source, ...params) => sqlite.query(source).run(...params),
    getFirstSync: (source, ...params) => sqlite.query(source).get(...params) ?? null,
    getAllSync: (source, ...params) => sqlite.query(source).all(...params),
    withTransactionSync: (task) => sqlite.transaction(task)(),
  };
  openTables(db);
  return { sqlite, storage: tableStorage(() => db) };
}

const settingsRecord: RecordEntry = {
  id: settingsId,
  revision: 1,
  data: settings,
  updatedAt: new Date(0).toISOString(),
};

describe("sync engine", () => {
  test("loads the account, keeps a snapshot and saves queued changes in order", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    expect(engine.getState()).toMatchObject({ ready: true, loaded: true, pending: 0 });
    expect(engine.getState().settings?.kind).toBe("settings");
    expect(device.snapshots.get(owner)?.map((r) => r.id)).toEqual([settingsId]);

    expect(engine.put(meal("Oats"))).toBe(true);
    expect(engine.put(meal("Eggs"))).toBe(true);
    await engine.flush();
    expect(fitness.state.saves.map((s) => (s.data?.kind === "meal" ? s.data.name : null))).toEqual(["Oats", "Eggs"]);
    expect(engine.getState().pending).toBe(0);
    expect(device.pending.get(owner)).toEqual([]);
  });

  test("reads the newest records contract Fitness stores, or 1 when it doesn't say", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    expect(engine.getState().storedContract).toBe(1);
    await engine.start();
    expect(engine.getState().storedContract).toBe(1);
    const load = fitness.transport.load;
    fitness.transport.load = async () => ({ ...(await load()), contract: 2 });
    await engine.refresh();
    expect(engine.getState().storedContract).toBe(2);
  });

  test("keeps the records contract Fitness last stored for the next launch offline", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const load = fitness.transport.load;
    fitness.transport.load = async () => ({ ...(await load()), contract: 5 });
    await new SyncEngine({ owner, transport: fitness.transport, storage: device.storage }).start();
    expect(device.contracts.get(owner)).toBe(5);

    fitness.state.offline = true;
    const reopened = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await reopened.start();
    expect(reopened.getState().online).toBe(false);
    expect(reopened.getState().storedContract).toBe(5);

    // A Fitness that stores an older contract replaces the kept one.
    fitness.state.offline = false;
    fitness.transport.load = async () => ({ ...(await load()), contract: 4 });
    await reopened.refresh();
    expect(reopened.getState().storedContract).toBe(4);
    expect(device.contracts.get(owner)).toBe(4);
  });

  test("opens offline from the snapshot and sends queued changes when Fitness answers", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    await new SyncEngine({ owner, transport: fitness.transport, storage: device.storage }).start();

    fitness.state.offline = true;
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    expect(engine.getState()).toMatchObject({ ready: true, loaded: false, online: false, error: "" });
    expect(engine.put(meal("Toast"))).toBe(true);
    await engine.flush();
    // The change shows at once and waits on the iPhone.
    expect(engine.getState().pending).toBe(1);
    expect(engine.getState().records.some((r) => r.data.kind === "meal")).toBe(true);
    expect(device.pending.get(owner)).toHaveLength(1);
    expect(engine.getState().profilePending).toBe(false);
    expect(engine.put({ ...settings, goal: "Build strength" }, settingsId)).toBe(true);
    expect(engine.getState().profilePending).toBe(true);

    fitness.state.offline = false;
    await engine.refresh();
    expect(engine.getState()).toMatchObject({ pending: 0, profilePending: false, online: true, loaded: true });
    expect([...fitness.records.values()].some((r) => r.data.kind === "meal")).toBe(true);
  });

  test("a conflict stops the queue until the cloud version is chosen", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    // Another device saved settings in the meantime.
    fitness.records.set(settingsId, { ...settingsRecord, revision: 2 });
    expect(engine.put({ ...settings, calories: 2500 }, settingsId)).toBe(true);
    expect(engine.put(meal("Later"))).toBe(true);
    await engine.flush();
    const state = engine.getState();
    expect(state.conflict?.current?.revision).toBe(2);
    expect(state.error).toContain("changed on another device");
    expect(state.pending).toBe(2);
    // Editing waits until the conflict is resolved.
    expect(engine.put(meal("Blocked"))).toBe(false);

    await engine.useCloud();
    const after = engine.getState();
    expect(after.conflict).toBeNull();
    expect(after.editorReset).toBe(1);
    expect(after.pending).toBe(0);
    expect(after.settings?.calories).toBe(settings.calories);
    expect([...fitness.records.values()].filter((r) => r.data.kind === "meal")).toHaveLength(1);
  });

  test("a week conflict explains how to retry the change after loading cloud settings", async () => {
    const fitness = fakeFitness([settingsRecord]);
    fitness.transport.save = async () => ({
      status: "conflict",
      current: settingsRecord,
      reason: "week_activity",
    });
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    expect(engine.put({ ...settings, dayPlans: { "2026-11-20": { type: "run", routine: null } } }, settingsId)).toBe(
      true,
    );
    await engine.flush();
    expect(engine.getState()).toMatchObject({
      conflict: { reason: "week_activity" },
      error:
        "A session was recorded or started on one of these days. Use the cloud version, then reopen the editor to see the updated plan.",
      pending: 1,
    });
    await engine.useCloud();
    expect(engine.getState()).toMatchObject({ conflict: null, pending: 0, settings });
  });

  test("refuses a stale editor and an invalid change without queueing", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    expect(engine.put({ ...settings, calories: 2400 }, settingsId, 0)).toBe(false);
    expect(engine.getState().error).toContain("changed since you opened it");
    expect(engine.put({ ...meal("Bad"), calories: -5 })).toBe(false);
    expect(engine.getState().error).toStartWith("This change was not saved.");
    expect(device.pending.get(owner) ?? []).toEqual([]);
  });

  test("an account mismatch stops loading", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({
      owner: "user_other",
      transport: fitness.transport,
      storage: memoryStorage().storage,
    });
    await engine.start();
    expect(engine.getState()).toMatchObject({
      ready: false,
      error: "Your account changed. Sign in again to continue.",
    });
  });

  test("latest reflects queued changes and removals", async () => {
    const fitness = fakeFitness([settingsRecord]);
    fitness.state.offline = true;
    const device = memoryStorage();
    device.storage.writeSnapshot(owner, [settingsRecord], 1);
    const engine = new SyncEngine({
      owner,
      transport: fitness.transport,
      storage: device.storage,
      uuid: (() => {
        let n = 0;
        return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
      })(),
    });
    await engine.start();
    const id = "11111111-1111-4111-8111-111111111111";
    engine.put(meal("A"), id);
    expect(engine.latest(id).revision).toBe(1);
    engine.put(null, id);
    expect(engine.latest(id)).toEqual({ revision: 2, data: null });
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
  });

  test("a load that a save overtook does not roll back the saved revision", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    // Hold the next load while it still reads revision 1.
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const load = fitness.transport.load;
    let held = true;
    fitness.transport.load = async () => {
      const result = await load();
      if (held) {
        held = false;
        await gate;
      }
      return result;
    };
    const refresh = engine.refresh();
    expect(engine.put({ ...settings, calories: 2600 }, settingsId)).toBe(true);
    const flushing = engine.flush();
    release();
    await refresh;
    await flushing;
    const saved = engine.getState().records.find((r) => r.id === settingsId);
    expect(saved?.revision).toBe(2);
    expect(device.snapshots.get(owner)?.find((r) => r.id === settingsId)?.revision).toBe(2);
  });

  test("a refused change holds the queue until it is discarded", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const save = fitness.transport.save;
    fitness.transport.save = async (request) => {
      if (request.data?.kind === "meal" && request.data.name === "Refused")
        throw new RejectedChange("Completed workouts keep their original results.");
      return save(request);
    };
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    engine.put(meal("Refused"));
    engine.put(meal("Next"));
    await engine.flush();
    expect(engine.getState().rejected?.message).toBe("Completed workouts keep their original results.");
    expect(engine.getState().pending).toBe(2);
    // Sending again is held until the person decides.
    await engine.flush();
    expect(fitness.state.saves.filter((m) => m.data?.kind === "meal")).toHaveLength(0);
    await engine.discardRejected();
    expect(engine.getState()).toMatchObject({ rejected: null, pending: 0, error: "" });
    expect(
      [...fitness.records.values()]
        .filter((r) => r.data.kind === "meal")
        .map((r) => r.data.kind === "meal" && r.data.name),
    ).toEqual(["Next"]);
  });

  test("a stopped engine ignores late replies and refuses changes", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = fitness.transport.save;
    fitness.transport.save = async (request) => {
      await gate;
      return save(request);
    };
    engine.put(meal("Late"));
    const flushing = engine.flush();
    engine.stop();
    device.snapshots.delete(owner);
    release();
    await flushing;
    expect(device.snapshots.has(owner)).toBe(false);
    expect(engine.put(meal("After"))).toBe(false);
  });

  test("the export includes typed values kept on the iPhone", async () => {
    const engine = new SyncEngine({
      owner,
      transport: fakeFitness([settingsRecord]).transport,
      storage: memoryStorage().storage,
    });
    await engine.start();
    const exported = JSON.parse(engine.draftExport({ "workout:1:0:0:value": "12" }));
    expect(exported).toMatchObject({ format: "fitness-pending-v1", typed: { "workout:1:0:0:value": "12" } });
  });

  test("a late acknowledgement keeps a newer version a load already brought in", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = fitness.transport.save;
    fitness.transport.save = async (request) => {
      const result = await save(request);
      await gate;
      return result;
    };
    engine.put({ ...settings, calories: 2600 }, settingsId);
    const flushing = engine.flush();
    // Another device saves revision 3 and a load brings it in first.
    await new Promise((resolve) => setTimeout(resolve, 1));
    fitness.records.set(settingsId, { ...settingsRecord, revision: 3, data: { ...settings, calories: 2800 } });
    fitness.transport.save = save;
    const refreshing = engine.refresh();
    await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    await flushing;
    await refreshing;
    const shown = engine.getState().records.find((r) => r.id === settingsId);
    expect(shown?.revision).toBe(3);
    expect(device.snapshots.get(owner)?.find((r) => r.id === settingsId)?.revision).toBe(3);
  });

  test("a load that saves kept overtaking runs again once the queue is sent", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    const load = fitness.transport.load;
    let overtakes = 4;
    fitness.transport.load = async () => {
      const result = await load();
      if (overtakes-- > 0) {
        // A save lands while the load is in flight.
        engine.put(meal(`Meal ${overtakes}`));
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      return result;
    };
    // Another device adds a record the next load should show.
    fitness.records.set("22222222-2222-4222-8222-222222222222", {
      id: "22222222-2222-4222-8222-222222222222",
      revision: 1,
      data: meal("From another device"),
      updatedAt: new Date(0).toISOString(),
    });
    expect(await engine.refresh()).toBe(true);
    expect(engine.getState().records.some((r) => r.data.kind === "meal" && r.data.name === "From another device")).toBe(
      true,
    );
  });

  test("a save reply that crossed a load can't bring back a record removed elsewhere", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    const id = "33333333-3333-4333-8333-333333333333";
    engine.put(meal("Oats"), id);
    await engine.flush();
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = fitness.transport.save;
    fitness.transport.save = async (request) => {
      const result = await save(request);
      await gate;
      return result;
    };
    // Edit the meal; its reply is held while another device removes it and
    // the iPhone loads the account.
    engine.put({ ...meal("Oats"), calories: 450 }, id);
    const flushing = engine.flush();
    await new Promise((resolve) => setTimeout(resolve, 1));
    fitness.records.delete(id);
    fitness.transport.save = save;
    const refreshing = engine.refresh();
    await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    await flushing;
    await refreshing;
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.snapshots.get(owner)?.some((r) => r.id === id)).toBe(false);
  });

  test("a replayed save receipt can't bring back a record removed elsewhere", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    const id = "44444444-4444-4444-8444-444444444444";
    // The save reaches Fitness but its reply is lost.
    const save = fitness.transport.save;
    let lose = true;
    const receipts = new Map<string, Awaited<ReturnType<typeof save>>>();
    fitness.transport.save = async (request) => {
      const stored = receipts.get(request.operationId);
      if (stored) return stored;
      const result = await save(request);
      receipts.set(request.operationId, result);
      if (lose) {
        lose = false;
        throw new OfflineError();
      }
      return result;
    };
    engine.put(meal("Oats"), id);
    await engine.flush();
    expect(engine.getState().pending).toBe(1);
    // Another device removes it, then the iPhone reconnects and retries.
    fitness.records.delete(id);
    await engine.refresh();
    expect(engine.getState().pending).toBe(0);
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.snapshots.get(owner)?.some((r) => r.id === id)).toBe(false);
  });

  test("a replayed save of a record removed elsewhere stays removed when the reconciling load fails", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    const id = "45454545-4545-4545-8545-454545454545";
    // Fitness answers a repeated change with its first reply, marked as
    // replayed, with the record as Fitness has it now.
    const save = fitness.transport.save;
    let lose = true;
    const receipts = new Map<string, SaveResult>();
    fitness.transport.save = async (request) => {
      const stored = receipts.get(request.operationId);
      if (stored?.status === "saved") return { ...stored, replayed: { current: fitness.records.get(id) ?? null } };
      const result = await save(request);
      receipts.set(request.operationId, result);
      if (lose) {
        lose = false;
        throw new OfflineError();
      }
      return result;
    };
    engine.put(meal("Oats"), id);
    await engine.flush();
    expect(engine.getState().pending).toBe(1);
    // Another device removes it. The iPhone loads, retries the save, and
    // loses its connection before it loads again.
    fitness.records.delete(id);
    const load = fitness.transport.load;
    let loads = 0;
    fitness.transport.load = async () => {
      if (++loads > 1) throw new OfflineError();
      return load();
    };
    await engine.refresh();
    expect(loads).toBe(2);
    expect(engine.getState().pending).toBe(0);
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.snapshots.get(owner)?.some((r) => r.id === id)).toBe(false);

    // Opening again offline shows the account without it.
    engine.stop();
    fitness.state.offline = true;
    const reopened = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await reopened.start();
    expect(reopened.getState().ready).toBe(true);
    expect(reopened.getState().records.some((r) => r.id === id)).toBe(false);
  });

  test("a first reply repeated by an older Fitness can't bring back a record removed elsewhere", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    let clock = 1000;
    const now = () => ++clock;
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await engine.start();
    const id = "46464646-4646-4646-8646-464646464646";
    const older = withoutMarkers(fitness);
    older.loseNext();
    engine.put(meal("Oats"), id);
    await engine.flush();
    expect(engine.getState().pending).toBe(1);
    // Another device removes it. The iPhone loads, retries the save, and
    // loses its connection before it loads again.
    fitness.records.delete(id);
    const loads = failAfter(fitness, 1);
    await engine.refresh();
    expect(loads()).toBe(2);
    // The reply doesn't say whether it was a first save, so the change
    // waits for a load, out of view.
    expect(engine.getState().pending).toBe(1);
    expect(device.pending.get(owner)?.[0]?.acknowledgedAt).toBeGreaterThan(1000);
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.snapshots.get(owner)?.some((r) => r.id === id)).toBe(false);

    // Opening again offline shows the account without it.
    engine.stop();
    fitness.state.offline = true;
    const reopened = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await reopened.start();
    expect(reopened.getState().ready).toBe(true);
    expect(reopened.getState().records.some((r) => r.id === id)).toBe(false);
    expect(reopened.getState().pending).toBe(1);
    // Once a load succeeds, it settles the change as Fitness has it.
    fitness.state.offline = false;
    fitness.transport.load = loadOf(fitness);
    await reopened.refresh();
    expect(reopened.getState().pending).toBe(0);
    expect(reopened.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.pending.get(owner)).toEqual([]);
    expect(older.saves()).toBe(2);
  });

  test("a change's first reply still shows it without waiting for a load", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    let clock = 1000;
    const engine = new SyncEngine({
      owner,
      transport: fitness.transport,
      storage: device.storage,
      now: () => ++clock,
    });
    await engine.start();
    const id = "47474747-4747-4747-8747-474747474747";
    // The load after the save fails, so only the save's reply shows it.
    fitness.transport.load = async () => {
      throw new OfflineError();
    };
    engine.put(meal("Oats"), id);
    await engine.flush();
    expect(engine.getState().pending).toBe(0);
    expect(engine.getState().records.find((r) => r.id === id)?.revision).toBe(1);
  });

  test("a change an older build queued can't bring back a record removed elsewhere", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const id = "48484848-4848-4848-8848-484848484848";
    const older = withoutMarkers(fitness);
    // An older build sent the change, lost the reply and kept it queued.
    const change = legacyChange(id);
    await fitness.transport.save(change.request);
    const device = legacyDevice([change]);
    // Another device removes the record.
    fitness.records.delete(id);
    // This build opens, loads, sends the moved change and can't load again.
    const loads = failAfter(fitness, 1);
    let clock = 1000;
    const now = () => ++clock;
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await engine.start();
    expect(loads()).toBe(2);
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.storage.readSnapshot(owner)?.some((r) => r.id === id)).toBe(false);
    expect(engine.getState().pending).toBe(1);

    // Opening again offline shows the account without it.
    engine.stop();
    fitness.state.offline = true;
    const reopened = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await reopened.start();
    expect(reopened.getState().ready).toBe(true);
    expect(reopened.getState().records.some((r) => r.id === id)).toBe(false);
    expect(older.saves()).toBe(2);
  });

  test("an unsent change an older build queued shows once Fitness marks its first save, even offline", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const id = "50505050-5050-4050-8050-505050505050";
    const device = legacyDevice([legacyChange(id)]);
    const loads = failAfter(fitness, 1);
    let clock = 1000;
    const now = () => ++clock;
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await engine.start();
    expect(loads()).toBe(2);
    expect(engine.getState().pending).toBe(0);
    expect(engine.getState().records.find((r) => r.id === id)?.revision).toBe(1);
    expect(device.storage.readSnapshot(owner)?.some((r) => r.id === id)).toBe(true);

    engine.stop();
    fitness.state.offline = true;
    const reopened = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await reopened.start();
    expect(reopened.getState().records.some((r) => r.id === id)).toBe(true);
  });

  test("an unsent change an older build queued is kept until a load shows it when Fitness doesn't mark its first save", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const id = "51515151-5151-4151-8151-515151515151";
    withoutMarkers(fitness);
    const device = legacyDevice([legacyChange(id)]);
    failAfter(fitness, 1);
    let clock = 1000;
    const now = () => ++clock;
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await engine.start();
    // Saved, but kept on this iPhone until a load shows it.
    expect(fitness.records.has(id)).toBe(true);
    expect(engine.getState().pending).toBe(1);
    expect(device.storage.readPending(owner)[0]?.acknowledgedAt).toBeGreaterThan(1000);

    engine.stop();
    fitness.state.offline = true;
    const reopened = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now });
    await reopened.start();
    expect(reopened.getState().pending).toBe(1);
    // It isn't sent again; the next load settles it and shows it.
    fitness.state.offline = false;
    fitness.transport.load = loadOf(fitness);
    await reopened.refresh();
    expect(reopened.getState().pending).toBe(0);
    expect(reopened.getState().records.find((r) => r.id === id)?.revision).toBe(1);
    expect(device.storage.readPending(owner)).toEqual([]);
    expect(device.storage.readSnapshot(owner)?.some((r) => r.id === id)).toBe(true);
  });

  test("a change waiting for a load settles on the next flush once Fitness is reachable", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    let clock = 1000;
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage, now: () => ++clock });
    await engine.start();
    const id = "52525252-5252-4252-8252-525252525252";
    withoutMarkers(fitness);
    // The load after the save fails, so the change waits.
    const loads = failAfter(fitness, 0);
    engine.put(meal("Oats"), id);
    await engine.flush();
    expect(loads()).toBe(1);
    expect(engine.getState().pending).toBe(1);
    expect(engine.getState().online).toBe(false);
    // Only waiting changes are queued: the retry the app runs every 30
    // seconds, which flushes while anything is pending, loads and settles it.
    const state = engine.getState();
    expect(state.pending > 0 && !state.saving && !state.conflict && !state.rejected).toBe(true);
    fitness.transport.load = loadOf(fitness);
    await engine.flush();
    expect(engine.getState().pending).toBe(0);
    expect(engine.getState().online).toBe(true);
    expect(engine.getState().records.find((r) => r.id === id)?.revision).toBe(1);
    expect(device.pending.get(owner)).toEqual([]);
  });

  test("a replay after a raise doesn't copy contract 5 records for older builds", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = legacyDevice([]);
    // Fitness stores contract 4 when the iPhone loads.
    const load = fitness.transport.load;
    fitness.transport.load = async () => ({ ...(await load()), contract: 4 });
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    const older = () =>
      (device.sqlite.query("SELECT records FROM snapshots WHERE owner = ?").get(owner) as { records: string } | null)
        ?.records;
    const before = older();
    expect(before).toBeDefined();
    // Then the contract is raised and another device saves settings that
    // use contract 5. A repeated save replies with them, under contract 5.
    const raised: RecordEntry = { ...settingsRecord, revision: 5 };
    fitness.transport.save = async (request) => ({
      status: "saved",
      record: { id: request.id, revision: 1, data: meal("Oats"), updatedAt: new Date(0).toISOString() },
      replayed: { current: raised },
      contract: 5,
    });
    fitness.transport.load = async () => {
      throw new OfflineError();
    };
    engine.put(meal("Oats"), settingsId === raised.id ? raised.id : crypto.randomUUID());
    await engine.flush();
    expect(engine.getState().storedContract).toBe(5);
    expect(device.storage.readContract(owner)).toBe(5);
    expect(older()).toBe(before);
  });

  test("a refused change later in the pass still reconciles an acknowledged save", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    const id = "55555555-5555-4555-8555-555555555555";
    const save = fitness.transport.save;
    // The first save lands, then another device removes the record before
    // the reply; the second change is refused.
    fitness.transport.save = async (request) => {
      if (request.data?.kind === "meal" && request.data.name === "Refused") throw new RejectedChange("Refused.");
      const result = await save(request);
      fitness.records.delete(id);
      return result;
    };
    engine.put(meal("Oats"), id);
    engine.put(meal("Refused"));
    await engine.flush();
    expect(engine.getState().rejected?.message).toBe("Refused.");
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.snapshots.get(owner)?.some((r) => r.id === id)).toBe(false);
  });

  test("loads run in order, so an older load never replaces a newer one", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const device = memoryStorage();
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: device.storage });
    await engine.start();
    const id = "66666666-6666-4666-8666-666666666666";
    engine.put(meal("Oats"), id);
    await engine.flush();
    // The first load reads the record and is held; the second sees it removed.
    const load = fitness.transport.load;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    fitness.transport.load = async () => {
      const result = await load();
      if (++calls === 1) await gate;
      return result;
    };
    const slow = engine.refresh();
    await new Promise((resolve) => setTimeout(resolve, 1));
    fitness.records.delete(id);
    // The newer refresh waits for the older load, then applies after it.
    const newer = engine.refresh();
    release();
    await slow;
    await newer;
    expect(engine.getState().records.some((r) => r.id === id)).toBe(false);
    expect(device.snapshots.get(owner)?.some((r) => r.id === id)).toBe(false);
  });

  test("a failed reconcile load keeps a refused change and its message", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    const save = fitness.transport.save;
    const load = fitness.transport.load;
    fitness.transport.save = async (request) => {
      if (request.data?.kind === "meal" && request.data.name === "Refused") throw new RejectedChange("Refused.");
      return save(request);
    };
    fitness.transport.load = async () => {
      throw new Error("Fitness had a problem. Try again shortly.");
    };
    engine.put(meal("Oats"));
    engine.put(meal("Refused"));
    await engine.flush();
    expect(engine.getState().rejected?.message).toBe("Refused.");
    expect(engine.getState().error).toContain("Fitness refused a change: Refused.");
    fitness.transport.load = load;
  });

  test("loads run in order, so the newest load's result stands after an older one fails", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    const load = fitness.transport.load;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    fitness.transport.load = async () => {
      if (++calls === 1) {
        await gate;
        throw new OfflineError();
      }
      return load();
    };
    const slow = engine.refresh();
    await new Promise((resolve) => setTimeout(resolve, 1));
    const newer = engine.refresh();
    release();
    expect(await slow).toBe(false);
    expect(await newer).toBe(true);
    // The newer load ran after the failed one, so its result stands.
    expect(engine.getState()).toMatchObject({ online: true, error: "", loaded: true });
  });

  test("a refusal shows at once while the reconcile load is still running", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    const save = fitness.transport.save;
    const load = fitness.transport.load;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fitness.transport.save = async (request) => {
      if (request.data?.kind === "meal" && request.data.name === "Refused") throw new RejectedChange("Refused.");
      return save(request);
    };
    fitness.transport.load = async () => {
      await gate;
      return load();
    };
    engine.put(meal("Oats"));
    engine.put(meal("Refused"));
    const flushing = engine.flush();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(engine.getState()).toMatchObject({ saving: false, rejected: { message: "Refused." } });
    release();
    await flushing;
    expect(engine.getState().rejected?.message).toBe("Refused.");
  });

  test("a save still waiting when the engine stops is never sent", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    const load = fitness.transport.load;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fitness.transport.load = async () => {
      await gate;
      return load();
    };
    const refreshing = engine.refresh();
    engine.put(meal("Queued"));
    engine.stop();
    release();
    await refreshing;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(fitness.state.saves).toHaveLength(0);
  });

  test("a reconcile load that succeeds after an offline refresh shows the phone online", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    const save = fitness.transport.save;
    const load = fitness.transport.load;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let loads = 0;
    fitness.transport.save = async (request) => {
      await gate;
      return save(request);
    };
    fitness.transport.load = async () => {
      if (++loads === 1) throw new OfflineError();
      return load();
    };
    engine.put(meal("Oats"));
    const flushing = engine.flush();
    // A refresh queued behind the save fails offline; the reconcile load after it succeeds.
    const refreshing = engine.refresh();
    release();
    await flushing;
    await refreshing;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(engine.getState()).toMatchObject({ online: true, error: "", pending: 0 });
  });

  test("a refusal keeps its message through an offline refresh and the reconcile after it", async () => {
    const fitness = fakeFitness([settingsRecord]);
    const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memoryStorage().storage });
    await engine.start();
    const save = fitness.transport.save;
    const load = fitness.transport.load;
    fitness.transport.save = async (request) => {
      if (request.data?.kind === "meal" && request.data.name === "Refused") throw new RejectedChange("Refused.");
      return save(request);
    };
    engine.put(meal("Oats"));
    engine.put(meal("Refused"));
    await engine.flush();
    fitness.transport.load = async () => {
      throw new OfflineError();
    };
    await engine.refresh();
    expect(engine.getState()).toMatchObject({ online: false, rejected: { message: "Refused." } });
    expect(engine.getState().error).toContain("Refused.");
    fitness.transport.load = load;
    await engine.refresh();
    expect(engine.getState()).toMatchObject({ online: true, pending: 1, rejected: { message: "Refused." } });
    expect(engine.getState().error).toContain("Refused.");
  });
});

test("changes an older build queued under an upper-case ID stay one record once Fitness stores it in lower case", async () => {
  const fitness = fakeFitness([settingsRecord]);
  // Fitness stores record IDs in lower case, as its database does.
  const save = fitness.transport.save;
  const sent: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  fitness.transport.save = async (request) => {
    sent.push(request.id);
    // Hold the second save until the first acknowledgement has been checked.
    if (sent.length === 2) await held;
    return save({ ...request, id: request.id.toLowerCase() });
  };
  const upper = crypto.randomUUID().toUpperCase();
  const memory = memoryStorage();
  memory.pending.set(owner, [
    { request: { operationId: crypto.randomUUID(), id: upper, revision: 0, data: meal("Oats") }, at: 1 },
    { request: { operationId: crypto.randomUUID(), id: upper, revision: 1, data: meal("Porridge") }, at: 2 },
  ]);
  let clock = 1000;
  const engine = new SyncEngine({ owner, transport: fitness.transport, storage: memory.storage, now: () => ++clock });
  const started = engine.start();
  while (sent.length < 2) await new Promise((resolve) => setTimeout(resolve, 0));
  // After the first acknowledgement, the stored lower-case record and the
  // change still queued under the upper-case ID show as one record.
  expect(fitness.records.get(upper.toLowerCase())?.revision).toBe(1);
  const pending = engine.getState().records.filter((r) => r.id.toLowerCase() === upper.toLowerCase());
  expect(pending).toHaveLength(1);
  expect(pending[0]?.data).toMatchObject({ name: "Porridge" });
  release();
  await started;
  // The queued requests go as they were queued.
  expect(sent).toEqual([upper, upper]);
  expect(fitness.records.get(upper.toLowerCase())?.revision).toBe(2);
  expect(engine.getState().pending).toBe(0);
  const shown = engine.getState().records.filter((r) => r.id.toLowerCase() === upper.toLowerCase());
  expect(shown).toHaveLength(1);
  expect(shown[0]?.data).toMatchObject({ name: "Porridge" });
  expect(engine.latest(upper).revision).toBe(2);
  engine.stop();
});
