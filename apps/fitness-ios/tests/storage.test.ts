import { Database as SQLite } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { defaultSettings, settingsId, settingsSchema } from "@bent/fitness-contracts/domain";
import { requiredContract } from "@bent/fitness-contracts";
import type { RecordEntry } from "@bent/fitness-contracts/domain";
import {
  forgetAccountIn,
  openTables,
  preparedDatabase,
  recordsMarker,
  tableDrafts,
  tableStorage,
} from "../src/data/tables";
import type { Database } from "../src/data/tables";
import type { Pending } from "../src/data/sync-engine";
import { SyncEngine as OlderEngine } from "./fixtures/contract-4/sync-engine";
import type { SyncStorage as OlderStorage } from "./fixtures/contract-4/sync-engine";

const owner = "user_synthetic";
const other = "user_other";
const records: RecordEntry[] = [
  {
    id: settingsId,
    revision: 3,
    data: defaultSettings("2026-11-02", "Australia/Brisbane"),
    updatedAt: "2026-11-20T00:00:00.000Z",
  },
];
const change = (operationId: string, at: number): Pending => ({
  request: {
    operationId,
    id: "00000000-0000-4000-8000-0000000000b1",
    revision: 0,
    data: { kind: "weight", date: "2026-11-20", kg: 80 },
  },
  at,
});
const operation = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

/** expo-sqlite's synchronous calls over an in-memory bun:sqlite database. */
function device() {
  const sqlite = new SQLite(":memory:");
  const db: Database = {
    execSync: (source) => void sqlite.exec(source),
    runSync: (source, ...params) => sqlite.query(source).run(...params),
    getFirstSync: (source, ...params) => sqlite.query(source).get(...params) ?? null,
    getAllSync: (source, ...params) => sqlite.query(source).all(...params),
    withTransactionSync: (task) => sqlite.transaction(task)(),
  };
  const rows = (table: string) => sqlite.query(`SELECT * FROM ${table} ORDER BY 1`).all();
  return { sqlite, db, rows };
}

/** The tables a build before records contract 5 keeps, with its rows. */
function olderBuild(sqlite: SQLite, queued: Pending[], snapshot = records) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS snapshots (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pending (
      operation_id TEXT PRIMARY KEY NOT NULL,
      owner TEXT NOT NULL,
      at INTEGER NOT NULL,
      item TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS drafts (owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (owner, key));
    CREATE TABLE IF NOT EXISTS device (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
  `);
  sqlite.query("INSERT OR REPLACE INTO snapshots (owner, records) VALUES (?, ?)").run(owner, JSON.stringify(snapshot));
  for (const item of queued)
    sqlite
      .query("INSERT INTO pending (operation_id, owner, at, item) VALUES (?, ?, ?, ?)")
      .run(item.request.operationId, owner, item.at, JSON.stringify(item));
  sqlite.query("INSERT OR REPLACE INTO drafts (owner, key, value) VALUES (?, ?, ?)").run(owner, "typed", "12");
  sqlite.query("INSERT OR REPLACE INTO device (key, value) VALUES (?, ?)").run("reminders", "on");
}

/** The snapshot an older build reads, with its own query; none without its table. */
function olderSnapshot(sqlite: SQLite) {
  if (!sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'snapshots'").get()) return null;
  const row = sqlite.query("SELECT records FROM snapshots WHERE owner = ?").get(owner) as { records: string } | null;
  return row ? (JSON.parse(row.records) as unknown) : null;
}

describe("device storage", () => {
  test("moves the contract 6 queue and leaves contract 6 a readable snapshot and a pending export after the raise", () => {
    const { db, sqlite, rows } = device();
    sqlite.exec(`
      CREATE TABLE snapshots_v3 (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
      CREATE TABLE pending_v3 (operation_id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL);
      CREATE TABLE contracts_v3 (owner TEXT PRIMARY KEY NOT NULL, contract INTEGER NOT NULL);
      CREATE TABLE drafts (owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (owner, key));
    `);
    sqlite.query("INSERT INTO snapshots_v3 VALUES (?, ?)").run(owner, JSON.stringify(records));
    sqlite.query("INSERT INTO contracts_v3 VALUES (?, 6)").run(owner);
    sqlite.query("INSERT INTO drafts VALUES (?, 'fitness:records:v3', '')").run(owner);
    const pending = change(operation(1), 1);
    sqlite.query("INSERT INTO pending_v3 VALUES (?, ?, 1, ?)").run(operation(1), owner, JSON.stringify(pending));

    openTables(db);
    const storage = tableStorage(() => db);
    expect(storage.readSnapshot(owner)).toEqual(records);
    expect(storage.readContract(owner)).toBe(6);
    expect(storage.readPending(owner)).toEqual([pending]);
    expect(rows("pending_v3")).toEqual([]);

    const date = "2026-11-20";
    const planSessionId = operation(5);
    const raised: RecordEntry[] = [
      {
        id: settingsId,
        revision: 4,
        updatedAt: "2026-11-20T00:00:00.000Z",
        data: {
          ...defaultSettings(date, "Australia/Brisbane"),
          extraSessions: { [date]: [{ type: "run", id: planSessionId }] },
        },
      },
      {
        id: operation(7),
        revision: 1,
        updatedAt: "2026-11-20T02:00:00.000Z",
        data: { kind: "run", date, minutes: 25, distanceKm: 5, notes: "", planSessionId },
      },
      {
        id: operation(8),
        revision: 1,
        updatedAt: "2026-11-20T03:00:00.000Z",
        data: { kind: "run", date, minutes: 48, distanceKm: 5, notes: "", unplanned: true },
      },
    ];
    storage.writeSnapshot(owner, raised, 7);
    const newChange = {
      ...change(operation(2), 2),
      request: { ...change(operation(2), 2).request, data: raised[1]?.data ?? null },
    };
    storage.addPending(owner, newChange);
    expect(storage.readSnapshot(owner)).toEqual(raised);
    expect(storage.readContract(owner)).toBe(7);
    expect(rows("snapshots_v3")).toHaveLength(1);
    const mirror = JSON.parse(
      String(sqlite.query("SELECT records FROM snapshots_v3 WHERE owner = ?").values(owner)[0]?.[0]),
    );
    expect(mirror.map(({ data }: RecordEntry) => requiredContract(data))).toEqual([1, 1, 1]);
    expect(rows("contracts_v3")).toEqual([{ owner, contract: 6 }]);
    expect(rows("pending_v3")).toEqual([]);
    const exportRow = sqlite.query("SELECT value FROM drafts WHERE owner = ? AND key = ?").values(owner, recordsMarker);
    expect(JSON.parse(String(exportRow[0]?.[0])).pending).toEqual([pending, newChange]);

    openTables(db);
    expect(storage.readSnapshot(owner)).toEqual(raised);
    expect(storage.readPending(owner)).toEqual([pending, newChange]);
    sqlite.query("DELETE FROM drafts WHERE owner = ?").run(owner);
    expect(storage.readSnapshot(owner)).toBeNull();
    expect(storage.readPending(owner)).toEqual([]);
    expect(rows("snapshots_v3")).toEqual([]);
  });
  test("keeps nutrition details and the moved queue across a contract 7 downgrade", () => {
    const { db, sqlite, rows } = device();
    sqlite.exec(`
      CREATE TABLE snapshots_v4 (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
      CREATE TABLE pending_v4 (operation_id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL);
      CREATE TABLE contracts_v4 (owner TEXT PRIMARY KEY NOT NULL, contract INTEGER NOT NULL);
      CREATE TABLE drafts (owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (owner, key));
    `);
    sqlite.query("INSERT INTO snapshots_v4 VALUES (?, ?)").run(owner, JSON.stringify(records));
    sqlite.query("INSERT INTO contracts_v4 VALUES (?, 7)").run(owner);
    sqlite.query("INSERT INTO drafts VALUES (?, 'fitness:records:v4', '')").run(owner);
    const oldChange = change(operation(1), 1);
    sqlite.query("INSERT INTO pending_v4 VALUES (?, ?, 1, ?)").run(operation(1), owner, JSON.stringify(oldChange));

    openTables(db);
    const storage = tableStorage(() => db);
    expect(storage.readSnapshot(owner)).toEqual(records);
    expect(storage.readContract(owner)).toBe(7);
    expect(storage.readPending(owner)).toEqual([oldChange]);
    expect(rows("pending_v4")).toEqual([]);

    const meal: RecordEntry = {
      id: operation(3),
      revision: 4,
      updatedAt: "2026-11-20T00:00:00.000Z",
      data: {
        kind: "regular",
        name: "Yoghurt",
        calories: 130,
        protein: 13,
        servingGrams: 140,
        nutrition: { source: "label", confidence: "high" },
      },
    };
    storage.writeSnapshot(owner, [...records, meal], 8);
    const newChange = {
      ...change(operation(2), 2),
      request: { ...change(operation(2), 2).request, data: meal.data },
    };
    storage.addPending(owner, newChange);
    const mirror = JSON.parse(
      String(sqlite.query("SELECT records FROM snapshots_v4 WHERE owner = ?").values(owner)[0]?.[0]),
    );
    expect(mirror.at(-1)).toMatchObject({
      revision: Number.MAX_SAFE_INTEGER - 1,
      data: { name: "Yoghurt", kind: "regular", calories: 130, protein: 13 },
    });
    expect(mirror.map(({ data }: RecordEntry) => requiredContract(data))).toEqual([1, 1]);
    expect(rows("contracts_v4")).toEqual([{ owner, contract: 7 }]);
    const value = sqlite.query("SELECT value FROM drafts WHERE owner = ? AND key = ?").values(owner, recordsMarker);
    expect(JSON.parse(String(value[0]?.[0])).pending).toEqual([oldChange, newChange]);

    openTables(db);
    expect(storage.readSnapshot(owner)?.at(-1)).toEqual(meal);
    expect(storage.readContract(owner)).toBe(8);
    expect(storage.readPending(owner)).toEqual([oldChange, newChange]);
    sqlite.query("DELETE FROM drafts WHERE owner = ?").run(owner);
    expect(storage.readSnapshot(owner)).toBeNull();
    expect(storage.readPending(owner)).toEqual([]);
    expect(rows("snapshots_v4")).toEqual([]);
  });

  test("keeps the Apple Watch speech choice and the moved queue across a contract 8 downgrade", () => {
    const { db, sqlite, rows } = device();
    sqlite.exec(`
      CREATE TABLE snapshots_v5 (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
      CREATE TABLE pending_v5 (operation_id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL);
      CREATE TABLE contracts_v5 (owner TEXT PRIMARY KEY NOT NULL, contract INTEGER NOT NULL);
      CREATE TABLE drafts (owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (owner, key));
    `);
    sqlite.query("INSERT INTO snapshots_v5 VALUES (?, ?)").run(owner, JSON.stringify(records));
    sqlite.query("INSERT INTO contracts_v5 VALUES (?, 8)").run(owner);
    sqlite.query("INSERT INTO drafts VALUES (?, 'fitness:records:v5', '')").run(owner);
    const oldChange = change(operation(1), 1);
    sqlite.query("INSERT INTO pending_v5 VALUES (?, ?, 1, ?)").run(operation(1), owner, JSON.stringify(oldChange));

    openTables(db);
    const storage = tableStorage(() => db);
    expect(storage.readSnapshot(owner)).toEqual(records);
    expect(storage.readContract(owner)).toBe(8);
    expect(storage.readPending(owner)).toEqual([oldChange]);
    expect(rows("pending_v5")).toEqual([]);

    const settings = records.find((record) => record.id === settingsId);
    if (settings?.data.kind !== "settings") throw new Error("Expected settings.");
    const quiet: RecordEntry = {
      ...settings,
      revision: settings.revision + 1,
      data: { ...settings.data, watchSpeech: false },
    };
    const updated = records.map((record) => (record.id === settingsId ? quiet : record));
    storage.writeSnapshot(owner, updated, 9);
    const mirror = JSON.parse(
      String(sqlite.query("SELECT records FROM snapshots_v5 WHERE owner = ?").values(owner)[0]?.[0]),
    ) as RecordEntry[];
    const mirrored = mirror.find((record) => record.id === settingsId);
    expect(mirrored?.revision).toBe(Number.MAX_SAFE_INTEGER - 1);
    expect(mirrored?.data).not.toHaveProperty("watchSpeech");
    expect(mirror.map(({ data }) => requiredContract(data)).every((contract) => contract <= 8)).toBe(true);
    expect(rows("contracts_v5")).toEqual([{ owner, contract: 8 }]);

    openTables(db);
    expect(storage.readSnapshot(owner)?.find((record) => record.id === settingsId)).toEqual(quiet);
    expect(storage.readContract(owner)).toBe(9);
    expect(storage.readPending(owner)).toEqual([oldChange]);
    sqlite.query("DELETE FROM drafts WHERE owner = ?").run(owner);
    expect(storage.readSnapshot(owner)).toBeNull();
    expect(storage.readPending(owner)).toEqual([]);
    expect(rows("snapshots_v5")).toEqual([]);
  });

  test("a fresh install keeps records, queued changes and the stored contract in its own tables", () => {
    const { db, rows } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    expect(storage.readSnapshot(owner)).toBeNull();
    expect(storage.readContract(owner)).toBeNull();
    storage.writeSnapshot(owner, records, 5);
    storage.addPending(owner, change(operation(2), 2));
    storage.addPending(owner, change(operation(1), 1));
    expect(storage.readSnapshot(owner)).toEqual(records);
    expect(storage.readContract(owner)).toBe(5);
    expect(storage.readPending(owner).map((p) => p.request.operationId)).toEqual([operation(1), operation(2)]);
    storage.acknowledge(owner, operation(1), []);
    expect(storage.readSnapshot(owner)).toEqual([]);
    expect(storage.readPending(owner)).toHaveLength(1);
    storage.removePending(owner, operation(2));
    expect(storage.readPending(owner)).toEqual([]);
    // Nothing goes where builds before contract 5 look.
    const tables = rows("sqlite_master").map((row) => (row as { name: string }).name);
    expect(tables).not.toContain("snapshots");
    expect(tables).not.toContain("pending");
  });

  test("opening copies an older build's snapshot and moves its queue in", () => {
    const { sqlite, db, rows } = device();
    olderBuild(sqlite, [change(operation(1), 1), change(operation(2), 2)]);
    openTables(db);
    const storage = tableStorage(() => db);
    expect(storage.readSnapshot(owner)).toEqual(records);
    expect(storage.readPending(owner).map((p) => p.request.operationId)).toEqual([operation(1), operation(2)]);
    // The older build keeps a snapshot it can open with, and nothing to send.
    expect(olderSnapshot(sqlite)).toEqual(records);
    expect(rows("pending")).toEqual([]);
    // Drafts and this iPhone's settings stay where every build reads them,
    // with the marker that this build keeps the account's records.
    expect(rows("drafts").map((row) => (row as { key: string }).key)).toEqual([recordsMarker, "typed"]);
    expect(tableDrafts(() => db).all(owner)).toEqual({ typed: "12" });
    expect(rows("device")).toEqual([{ key: "reminders", value: "on" }]);
  });

  test("an older build's snapshot never replaces this build's, and its queue still moves", () => {
    const { sqlite, db, rows } = device();
    olderBuild(sqlite, [change(operation(1), 1)]);
    openTables(db);
    const storage = tableStorage(() => db);
    storage.writeSnapshot(owner, [], 5);
    storage.acknowledge(owner, operation(1), []);
    openTables(db);
    expect(storage.readSnapshot(owner)).toEqual([]);
    expect(storage.readPending(owner)).toEqual([]);

    // An older build installed over this one loads other records and
    // queues a change, then this build is installed again.
    const other = [{ ...records[0], revision: 4 }] as RecordEntry[];
    olderBuild(sqlite, [change(operation(3), 3)], other);
    openTables(db);
    // Its change reaches this build; its snapshot waits for the next load.
    expect(storage.readPending(owner).map((p) => p.request.operationId)).toEqual([operation(3)]);
    expect(storage.readSnapshot(owner)).toEqual([]);
    expect(olderSnapshot(sqlite)).toEqual(other);
    expect(rows("pending")).toEqual([]);
  });

  test("while Fitness stores a contract below 5, each snapshot is kept for older builds too", () => {
    // A fresh install, with no table of an older build's yet.
    const { sqlite, db } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    expect(olderSnapshot(sqlite)).toBeNull();
    storage.writeSnapshot(owner, records, 4);
    // An older build's own query finds it.
    expect(olderSnapshot(sqlite)).toEqual(records);
    // Saves acknowledged under contract 4 keep it current too.
    const saved = [{ ...records[0], revision: 2 }] as RecordEntry[];
    storage.addPending(owner, change(operation(1), 1));
    storage.acknowledge(owner, operation(1), saved);
    expect(olderSnapshot(sqlite)).toEqual(saved);

    // From contract 5 on, the copy stops and the last one stays.
    const raised = [{ ...records[0], revision: 3 }] as RecordEntry[];
    storage.writeSnapshot(owner, raised, 5);
    expect(storage.readSnapshot(owner)).toEqual(raised);
    expect(olderSnapshot(sqlite)).toEqual(saved);
    storage.addPending(owner, change(operation(2), 2));
    storage.acknowledge(owner, operation(2), [{ ...records[0], revision: 4 }] as RecordEntry[]);
    expect(olderSnapshot(sqlite)).toEqual(saved);
    // Signing out deletes it.
    forgetAccountIn(db, owner);
    expect(olderSnapshot(sqlite)).toBeNull();
  });

  test("a saved change's copy for older builds follows the contract its reply names", () => {
    const { sqlite, db } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    // Loaded while Fitness stores contract 4.
    storage.writeSnapshot(owner, records, 4);
    expect(olderSnapshot(sqlite)).toEqual(records);
    // Then raised: the reply carries records stored under contract 5.
    const raised = [{ ...records[0], revision: 7 }] as RecordEntry[];
    storage.addPending(owner, change(operation(1), 1));
    storage.acknowledge(owner, operation(1), raised, 5);
    expect(storage.readSnapshot(owner)).toEqual(raised);
    expect(storage.readContract(owner)).toBe(5);
    expect(olderSnapshot(sqlite)).toEqual(records);
    // A reply naming contract 4, or none, from a release before the field,
    // keeps the copy current.
    const other = device();
    openTables(other.db);
    const otherStorage = tableStorage(() => other.db);
    otherStorage.writeSnapshot(owner, records, 4);
    for (const contract of [4, undefined]) {
      const saved = [{ ...records[0], revision: contract ?? 9 }] as RecordEntry[];
      otherStorage.addPending(owner, change(operation(2), 2));
      otherStorage.acknowledge(owner, operation(2), saved, contract);
      expect(olderSnapshot(other.sqlite)).toEqual(saved);
    }
    expect(otherStorage.readContract(owner)).toBe(4);
  });

  test("an older build installed over this one opens with the copy, or shows its update message, never a spinner", async () => {
    // Builds before contract 5, with their own storage queries and engine,
    // against a Fitness that asks them to update.
    const older = (sqlite: SQLite) => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS snapshots (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS pending (operation_id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL);
      `);
      const storage: OlderStorage = {
        readSnapshot: (o) => {
          const row = sqlite.query("SELECT records FROM snapshots WHERE owner = ?").get(o) as {
            records: string;
          } | null;
          return row ? (JSON.parse(row.records) as RecordEntry[]) : null;
        },
        writeSnapshot: () => undefined,
        readPending: () => [],
        addPending: () => undefined,
        removePending: () => undefined,
        acknowledge: () => undefined,
      };
      return new OlderEngine({
        owner,
        storage,
        transport: {
          load: async () => {
            throw new Error(
              "Update bent Fitness to the latest version to keep syncing. Changes on this iPhone stay queued until then.",
            );
          },
          save: async () => {
            throw new Error("Update bent Fitness to the latest version to keep syncing.");
          },
        },
      });
    };
    // What the older build shows, as its App decides it.
    const screen = (state: ReturnType<OlderEngine["getState"]>) => {
      if (!state.ready) return state.error || !state.online ? "update message" : "opening";
      if (!state.settings) return state.loaded || !state.online ? "onboarding" : "spinner";
      return "plan";
    };

    // Set up before the raise: the copy holds the settings, so it opens.
    const set = device();
    openTables(set.db);
    tableStorage(() => set.db).writeSnapshot(owner, records, 4);
    const opened = older(set.sqlite);
    await opened.start();
    expect(screen(opened.getState())).toBe("plan");

    // A snapshot without settings, as before onboarding, leaves no copy.
    const empty = device();
    openTables(empty.db);
    const storage = tableStorage(() => empty.db);
    storage.writeSnapshot(owner, records, 4);
    storage.writeSnapshot(owner, [], 4);
    expect(olderSnapshot(empty.sqlite)).toBeNull();
    const updating = older(empty.sqlite);
    await updating.start();
    expect(screen(updating.getState())).toBe("update message");
    // A copy of `[]` would have kept it on the spinner.
    empty.sqlite.query("INSERT INTO snapshots (owner, records) VALUES (?, '[]')").run(owner);
    const trapped = older(empty.sqlite);
    await trapped.start();
    expect(screen(trapped.getState())).toBe("spinner");
  });

  test("an account first used after the raise leaves older builds no snapshot", () => {
    const { sqlite, db } = device();
    openTables(db);
    tableStorage(() => db).writeSnapshot(owner, records, 5);
    expect(olderSnapshot(sqlite)).toBeNull();
  });

  test("an older build installed after a raise opens with the snapshot it can read", () => {
    const { sqlite, db } = device();
    olderBuild(sqlite, []);
    openTables(db);
    const storage = tableStorage(() => db);
    // This build loads records that use contract 5.
    const raised = [{ ...records[0], revision: 9 }] as RecordEntry[];
    storage.writeSnapshot(owner, raised, 5);
    // The older build reads its own table, as builds before contract 5 do,
    // and finds its snapshot, so it opens and reaches Settings.
    const row = sqlite.query("SELECT records FROM snapshots WHERE owner = ?").get(owner) as { records: string } | null;
    expect(row ? JSON.parse(row.records) : null).toEqual(records);
    expect(storage.readSnapshot(owner)).toEqual(raised);
  });

  test("moves the contract 5 queue and keeps its snapshot readable after a structured plan is saved", () => {
    const { sqlite, db } = device();
    sqlite.exec(`
      CREATE TABLE snapshots_v2 (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
      CREATE TABLE pending_v2 (operation_id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL);
      CREATE TABLE contracts (owner TEXT PRIMARY KEY NOT NULL, contract INTEGER NOT NULL);
    `);
    sqlite.query("INSERT INTO snapshots_v2 VALUES (?, ?)").run(owner, JSON.stringify(records));
    const queued = change(operation(1), 1);
    sqlite.query("INSERT INTO pending_v2 VALUES (?, ?, ?, ?)").run(operation(1), owner, 1, JSON.stringify(queued));
    sqlite.query("INSERT INTO contracts VALUES (?, 5)").run(owner);
    openTables(db);
    const storage = tableStorage(() => db);
    expect(storage.readSnapshot(owner)).toEqual(records);
    expect(storage.readContract(owner)).toBe(5);
    expect(storage.readPending(owner)).toEqual([queued]);
    expect(sqlite.query("SELECT * FROM pending_v2").all()).toEqual([]);

    const run = { name: "Intervals", steps: [{ name: "Warm up", metric: "time", target: 300 }] };
    const data = settingsSchema.parse({
      ...defaultSettings("2026-11-02", "Australia/Brisbane"),
      weeklyRuns: { Monday: run },
    });
    const raised = [{ id: settingsId, revision: 4, updatedAt: "2026-11-21T00:00:00Z", data }];
    storage.writeSnapshot(owner, raised, 6);
    expect(storage.readSnapshot(owner)).toEqual(raised);
    expect(sqlite.query("SELECT records FROM snapshots_v2 WHERE owner = ?").get(owner)).toEqual({
      records: JSON.stringify(records),
    });
    openTables(db);
    expect(storage.readPending(owner)).toEqual([queued]);
    expect(storage.readSnapshot(owner)).toEqual(raised);
  });

  test("signing out deletes the account's snapshot, queue, drafts and contract", () => {
    const { sqlite, db, rows } = device();
    olderBuild(sqlite, [change(operation(1), 1)]);
    openTables(db);
    const storage = tableStorage(() => db);
    storage.writeSnapshot(owner, records, 5);
    storage.writeSnapshot(other, records, 4);
    storage.addPending(other, change(operation(2), 2));
    forgetAccountIn(db, owner);
    expect(storage.readSnapshot(owner)).toBeNull();
    // The older build's snapshot copy goes too.
    expect(olderSnapshot(sqlite)).toBeNull();
    expect(storage.readPending(owner)).toEqual([]);
    expect(storage.readContract(owner)).toBeNull();
    expect(new Set(rows("drafts").map((row) => (row as { owner: string }).owner))).toEqual(new Set([other]));
    // Other accounts and this iPhone's settings stay.
    expect(storage.readSnapshot(other)).toEqual(records);
    expect(storage.readPending(other)).toHaveLength(1);
    expect(storage.readContract(other)).toBe(4);
    expect(rows("device")).toEqual([{ key: "reminders", value: "on" }]);
  });

  test("a fresh install's mirrors cannot bring back an account after an older build signs out", () => {
    const { db, rows, sqlite } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    storage.writeSnapshot(owner, records, 4);
    expect(rows("snapshots_v2")).toHaveLength(1);
    // Sign out in the contract-4 build, which knows only its own snapshot and the shared drafts.
    sqlite.query("DELETE FROM snapshots WHERE owner = ?").run(owner);
    sqlite.query("DELETE FROM drafts WHERE owner = ?").run(owner);
    openTables(db);
    expect(storage.readSnapshot(owner)).toBeNull();
    expect(storage.readContract(owner)).toBeNull();
    expect(rows("snapshots_v2")).toEqual([]);
    expect(rows("drafts")).toEqual([]);
  });

  test("an older build signing out deletes this build's records for the account", () => {
    const { sqlite, db, rows } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    storage.writeSnapshot(owner, records, 5);
    storage.addPending(owner, change(operation(1), 1));
    storage.writeSnapshot(other, records, 4);
    tableDrafts(() => db).set(owner, "typed", "12");
    // An older build's sign-out, as builds before records contract 5 run it.
    olderBuild(sqlite, []);
    sqlite.transaction(() => {
      for (const table of ["snapshots", "pending", "drafts"])
        sqlite.query(`DELETE FROM ${table} WHERE owner = ?`).run(owner);
    })();
    expect(storage.readSnapshot(owner)).toBeNull();
    expect(storage.readPending(owner)).toEqual([]);
    expect(storage.readContract(owner)).toBeNull();
    // Other accounts keep theirs.
    expect(storage.readSnapshot(other)).toEqual(records);
    expect(storage.readContract(other)).toBe(4);
    expect(rows("drafts")).toEqual([
      { owner: other, key: "fitness:records:v2", value: expect.any(String) },
      { owner: other, key: "fitness:records:v3", value: expect.any(String) },
      { owner: other, key: "fitness:records:v4", value: expect.any(String) },
      { owner: other, key: "fitness:records:v5", value: expect.any(String) },
      { owner: other, key: recordsMarker, value: expect.any(String) },
    ]);
  });

  test("opening deletes records kept for an account whose marker is gone, and keeps newer drafts", () => {
    const { sqlite, db } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    storage.writeSnapshot(owner, records, 5);
    storage.addPending(owner, change(operation(1), 1));
    // The marker went without its trigger, as in a database copied without it.
    sqlite.exec("DROP TRIGGER forget_records_v6");
    sqlite.query("DELETE FROM drafts WHERE owner = ?").run(owner);
    tableDrafts(() => db).set(owner, "typed", "12");
    openTables(db);
    expect(storage.readSnapshot(owner)).toBeNull();
    expect(storage.readPending(owner)).toEqual([]);
    expect(storage.readContract(owner)).toBeNull();
    expect(tableDrafts(() => db).all(owner)).toEqual({ typed: "12" });
    // The trigger is back for the next sign-out.
    storage.writeSnapshot(owner, records, 5);
    sqlite.query("DELETE FROM drafts WHERE owner = ?").run(owner);
    expect(storage.readSnapshot(owner)).toBeNull();
  });

  test("an older build's export of pending changes includes the changes this build queued", () => {
    const { sqlite, db } = device();
    olderBuild(sqlite, [change(operation(1), 1)]);
    openTables(db);
    const storage = tableStorage(() => db);
    storage.addPending(owner, change(operation(2), 2));
    storage.addPending(owner, change(operation(3), 3));
    storage.acknowledge(owner, operation(2), records);
    storage.addPending(owner, change(operation(4), 4));
    storage.removePending(owner, operation(4));
    // An older build's export, as builds before records contract 5 make it:
    // its own queue, which is empty here, and every draft.
    const typed = Object.fromEntries(
      sqlite
        .query("SELECT key, value FROM drafts WHERE owner = ? ORDER BY key")
        .all(owner)
        .map((row) => {
          const { key, value } = row as { key: string; value: string };
          return [key, value];
        }),
    );
    const exported = JSON.parse(JSON.stringify({ format: "fitness-pending-v1", pending: [], typed }, null, 2)) as {
      typed: Record<string, string>;
    };
    expect(Object.keys(exported.typed)).toEqual([
      "fitness:records:v2",
      "fitness:records:v3",
      "fitness:records:v4",
      "fitness:records:v5",
      recordsMarker,
      "typed",
    ]);
    const marker = JSON.parse(exported.typed[recordsMarker] ?? "") as { note: string; pending: Pending[] };
    expect(marker.note).toBe("Changes a newer bent Fitness build had not saved yet.");
    expect(marker.pending).toEqual([change(operation(1), 1), change(operation(3), 3)]);
    expect(marker.pending).toEqual(storage.readPending(owner));
    // This build never counts or exports the marker as a typed value.
    expect(tableDrafts(() => db).all(owner)).toEqual({ typed: "12" });
  });

  test("a change waiting for a load is kept in the queue and the marker, and the load removes it with its snapshot", () => {
    const { db } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    storage.addPending(owner, change(operation(1), 1));
    storage.addPending(owner, change(operation(2), 2));
    const held = { ...change(operation(1), 1), acknowledgedAt: 50 };
    storage.updatePending(owner, held);
    expect(storage.readPending(owner)).toEqual([held, change(operation(2), 2)]);
    const marker = () =>
      (
        JSON.parse(
          (
            db.getFirstSync("SELECT value FROM drafts WHERE owner = ? AND key = ?", owner, recordsMarker) as {
              value: string;
            }
          ).value,
        ) as { pending: Pending[] }
      ).pending;
    expect(marker()).toEqual([held, change(operation(2), 2)]);
    storage.writeSnapshot(owner, records, 5, [operation(1)]);
    expect(storage.readSnapshot(owner)).toEqual(records);
    expect(storage.readPending(owner)).toEqual([change(operation(2), 2)]);
    expect(marker()).toEqual([change(operation(2), 2)]);
  });

  test("this build's drafts leave out the marker and can't remove it", () => {
    const { db, rows } = device();
    openTables(db);
    const storage = tableStorage(() => db);
    const drafts = tableDrafts(() => db);
    storage.addPending(owner, change(operation(1), 1));
    drafts.set(owner, "typed", "12");
    expect(drafts.get(owner, "typed")).toBe("12");
    expect(drafts.all(owner)).toEqual({ typed: "12" });
    drafts.remove(owner, "typed");
    drafts.remove(owner, recordsMarker);
    expect(drafts.all(owner)).toEqual({});
    expect(rows("drafts").map((row) => (row as { key: string }).key)).toEqual([recordsMarker]);
    expect(storage.readPending(owner)).toHaveLength(1);
  });

  test("draft changes applied together are kept together or not at all", () => {
    const { db } = device();
    openTables(db);
    const drafts = tableDrafts(() => db);
    drafts.set(owner, "older", "8");
    drafts.apply(owner, { newer: "9", older: null });
    expect(drafts.all(owner)).toEqual({ newer: "9" });
    let writes = 0;
    const failing: Database = {
      ...db,
      runSync: (source, ...params) => {
        if (++writes === 2) throw new Error("disk I/O error");
        return db.runSync(source, ...params);
      },
    };
    expect(() => tableDrafts(() => failing).apply(owner, { kept: "9", newer: null })).toThrow("disk I/O error");
    expect(drafts.all(owner)).toEqual({ newer: "9" });
  });

  test("the database is kept only once its tables are set up, and set up again after a failure", () => {
    const opened: string[] = [];
    let fail = true;
    const database = preparedDatabase(
      () => {
        const name = `handle-${opened.length + 1}`;
        opened.push(name);
        return name;
      },
      () => {
        if (fail) throw new Error("disk I/O error");
      },
      (db) => opened.push(`closed ${db}`),
    );
    expect(() => database()).toThrow("disk I/O error");
    expect(opened).toEqual(["handle-1", "closed handle-1"]);
    fail = false;
    expect(database()).toBe("handle-3");
    expect(database()).toBe("handle-3");
    expect(opened).toEqual(["handle-1", "closed handle-1", "handle-3"]);
  });
});
