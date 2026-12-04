import { Database as SQLite } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import type { Mutation, RecordEntry, SaveResult } from "@bent/fitness-contracts/domain";
import { SyncEngine } from "../src/data/sync-engine";
import { openTables, tableStorage } from "../src/data/tables";
import type { Database } from "../src/data/tables";
import { removeWeighIn, saveWeighIn, seenWeighIn } from "../src/screens/progress/summary";

const owner = "user_synthetic";
const weighInId = "00000000-0000-4000-8000-000000000001";
const weight = (kg: number) => ({ kind: "weight" as const, date: "2026-11-20", kg });
const entry = (revision: number, kg: number): RecordEntry => ({
  id: weighInId,
  revision,
  data: weight(kg),
  updatedAt: "2026-11-20T00:00:00.000Z",
});

/** Fitness with one synthetic weigh-in, saving changes only against the current revision. */
function fitness() {
  const records = new Map<string, RecordEntry>([
    [
      settingsId,
      {
        id: settingsId,
        revision: 1,
        data: defaultSettings("2026-11-02", "Australia/Brisbane"),
        updatedAt: "2026-11-20T00:00:00.000Z",
      },
    ],
    [weighInId, entry(1, 80)],
  ]);
  const saves: Mutation[] = [];
  const transport = {
    load: async () => ({ owner, records: [...records.values()] }),
    async save(request: Mutation): Promise<SaveResult> {
      saves.push(request);
      const current = records.get(request.id) ?? null;
      if ((current?.revision ?? 0) !== request.revision) return { status: "conflict", current };
      if (!request.data) {
        records.delete(request.id);
        return { status: "saved", record: null, first: true };
      }
      const record = { ...entry(request.revision + 1, 0), id: request.id, data: request.data };
      records.set(request.id, record);
      return { status: "saved", record, first: true };
    },
  };
  return { records, saves, transport };
}

/** The app's sync engine over a synthetic SQLite database. */
async function engineOn(server: ReturnType<typeof fitness>) {
  const sqlite = new SQLite(":memory:");
  const db: Database = {
    execSync: (source) => void sqlite.exec(source),
    runSync: (source, ...params) => sqlite.query(source).run(...params),
    getFirstSync: (source, ...params) => sqlite.query(source).get(...params) ?? null,
    getAllSync: (source, ...params) => sqlite.query(source).all(...params),
    withTransactionSync: (task) => sqlite.transaction(task)(),
  };
  openTables(db);
  const engine = new SyncEngine({ owner, storage: tableStorage(() => db), transport: server.transport });
  await engine.start();
  return engine;
}

const shownWeight = (engine: SyncEngine) => engine.getState().records.find((record) => record.id === weighInId)?.data;

describe("weigh-in edits and removals", () => {
  test("an edit of a weigh-in that changed since it was shown doesn't overwrite the newer value", async () => {
    const server = fitness();
    const engine = await engineOn(server);
    // The person opens Edit on the 80 kg weigh-in.
    const seen = seenWeighIn(engine.getState().records, weighInId);
    expect(seen).toEqual({ id: weighInId, revision: 1, data: weight(80) });
    // Apple Health on another device saves 79 kg for the same date.
    server.records.set(weighInId, entry(2, 79));
    await engine.refresh();

    expect(saveWeighIn(engine, engine.getState().records, weight(81), seen)).toBe("changed");
    await engine.flush();
    expect(server.saves).toEqual([]);
    expect(server.records.get(weighInId)?.data).toEqual(weight(79));
    expect(shownWeight(engine)).toEqual(weight(79));
  });

  test("a removal of a weigh-in that changed since it was shown doesn't delete the newer value", async () => {
    const server = fitness();
    const engine = await engineOn(server);
    const seen = seenWeighIn(engine.getState().records, weighInId);
    server.records.set(weighInId, entry(2, 79));
    await engine.refresh();

    expect(removeWeighIn(engine, seen)).toBe("changed");
    await engine.flush();
    expect(server.saves).toEqual([]);
    expect(server.records.get(weighInId)?.data).toEqual(weight(79));
  });

  test("an edit of a weigh-in removed since it was shown is refused", async () => {
    const server = fitness();
    const engine = await engineOn(server);
    const seen = seenWeighIn(engine.getState().records, weighInId);
    server.records.delete(weighInId);
    await engine.refresh();
    expect(saveWeighIn(engine, engine.getState().records, weight(81), seen)).toBe("removed");
    expect(removeWeighIn(engine, seen)).toBe("removed");
    expect(engine.getState().pending).toBe(0);
  });

  test("an edit or removal of the weigh-in as shown saves against the revision shown", async () => {
    const server = fitness();
    const engine = await engineOn(server);
    const seen = seenWeighIn(engine.getState().records, weighInId);
    expect(saveWeighIn(engine, engine.getState().records, weight(81), seen)).toBe("saved");
    await engine.flush();
    expect(server.saves.map(({ id, revision, data }) => ({ id, revision, data }))).toEqual([
      { id: weighInId, revision: 1, data: weight(81) },
    ]);
    expect(server.records.get(weighInId)?.data).toEqual(weight(81));

    const edited = seenWeighIn(engine.getState().records, weighInId);
    expect(edited?.revision).toBe(2);
    expect(removeWeighIn(engine, edited)).toBe("saved");
    await engine.flush();
    expect(server.records.has(weighInId)).toBe(false);
  });

  test("a new weigh-in replaces the one saved for its date, as before", async () => {
    const server = fitness();
    const engine = await engineOn(server);
    const nextDay = { ...weight(78), date: "2026-11-21" };
    // An edit moved to another date saves there, beside the edited weigh-in.
    const seen = seenWeighIn(engine.getState().records, weighInId);
    expect(saveWeighIn(engine, engine.getState().records, nextDay, seen)).toBe("saved");
    expect(saveWeighIn(engine, engine.getState().records, weight(82))).toBe("saved");
    await engine.flush();
    expect(server.records.get(weighInId)?.data).toEqual(weight(82));
    expect([...server.records.values()].filter((record) => record.data.kind === "weight")).toHaveLength(2);
  });

  test("the Body screen saves and removes weigh-ins through these checks", async () => {
    const screen = await Bun.file(new URL("../src/screens/progress/BodyScreen.tsx", import.meta.url)).text();
    expect(screen).not.toContain("sync.put(");
    expect(screen).toContain("saveWeighIn(sync, sync.records, result.data, editing)");
    expect(screen).toContain("removeWeighIn(sync, seen)");
    expect(screen).toContain("setEditing(seenWeighIn(sync.records, weigh.id))");
  });
});
