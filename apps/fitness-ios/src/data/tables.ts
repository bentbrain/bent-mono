import { z } from "zod";
import { recordSchema } from "@bent/fitness-contracts/domain";
import { pendingSchema } from "./sync-engine";
import type { Pending, SyncStorage } from "./sync-engine";

type Value = string | number | null;
const rowSchema = z.object({ item: z.string() });
/** The synchronous SQLite calls the app makes, as expo-sqlite provides them. */
export type Database = {
  execSync(source: string): void;
  runSync(source: string, ...params: Value[]): unknown;
  getFirstSync(source: string, ...params: Value[]): unknown;
  getAllSync(source: string, ...params: Value[]): unknown[];
  withTransactionSync(task: () => void): void;
};

/**
 * The database `open` returns, kept once `prepare` succeeds on it. When
 * `prepare` fails, the handle is closed and the next call opens and
 * prepares it again, so no caller uses tables that weren't set up.
 */
export function preparedDatabase<T>(open: () => T, prepare: (db: T) => void, close: (db: T) => void) {
  let ready: T | undefined;
  return () => {
    if (ready) return ready;
    const db = open();
    try {
      prepare(db);
    } catch (error) {
      try {
        close(db);
      } catch {
        // The failure that matters is the one rethrown below.
      }
      throw error;
    }
    ready = db;
    return db;
  };
}

/**
 * Builds before records contract 5 keep each account's records in
 * `snapshots` and its queued changes in `pending`. This build keeps them in
 * `snapshots_v2` and `pending_v2`, which those builds don't read, so an
 * older build installed over this one never shows records it can't read or
 * queues changes against them. Drafts, contracts and device values stay
 * shared.
 */
const legacyTables = ["snapshots", "pending"] as const;
/**
 * Every build deletes an account's drafts when it signs out, so while this
 * build keeps an account's records it keeps this draft too. When an older
 * build signs out, deleting the draft deletes this build's records,
 * queue and stored contract for the account in the same statement.
 * Older builds count it among the typed values waiting on this iPhone and
 * export it with them, so its value holds a copy of the account's queued
 * changes, kept current with every change to the queue: an older build's
 * export of pending changes includes the ones this build hadn't sent.
 */
export const recordsMarker = "fitness:records:v2";
const markerNote = "Changes a newer bent Fitness build had not saved yet.";

/** The marker's value for `owner`: a note and the account's queue. */
function markerValue(db: Database, owner: string) {
  const pending = db
    .getAllSync("SELECT item FROM pending_v2 WHERE owner = ? ORDER BY at, operation_id", owner)
    .map((row): unknown => JSON.parse(rowSchema.parse(row).item));
  return JSON.stringify({ note: markerNote, pending });
}

/**
 * Marks that this build keeps records for `owner`, with the account's
 * current queue. An update, never a delete, so the trigger doesn't fire.
 */
function mark(db: Database, owner: string) {
  db.runSync(
    "INSERT INTO drafts (owner, key, value) VALUES (?, ?, ?) ON CONFLICT(owner, key) DO UPDATE SET value = excluded.value",
    owner,
    recordsMarker,
    markerValue(db, owner),
  );
}

/**
 * Creates the tables, then moves any snapshots and queued changes an older
 * build left into this build's tables, in one transaction. Moving, not
 * copying, means an older build never sends a change this build sent. A
 * queued change keeps its place. A snapshot an older build left is newer
 * than this build's, since each move empties the older build's table, so
 * it replaces this build's. Running it again moves only what an older
 * build added since. Records kept for an account whose marker is gone,
 * because an older build signed it out, are deleted.
 */
export function openTables(db: Database) {
  db.execSync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS snapshots_v2 (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pending_v2 (
      operation_id TEXT PRIMARY KEY NOT NULL,
      owner TEXT NOT NULL,
      at INTEGER NOT NULL,
      item TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pending_v2_owner ON pending_v2 (owner, at);
    CREATE TABLE IF NOT EXISTS drafts (owner TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (owner, key));
    CREATE TABLE IF NOT EXISTS device (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS contracts (owner TEXT PRIMARY KEY NOT NULL, contract INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS forget_records_v2 AFTER DELETE ON drafts WHEN OLD.key = '${recordsMarker}'
    BEGIN
      DELETE FROM snapshots_v2 WHERE owner = OLD.owner;
      DELETE FROM pending_v2 WHERE owner = OLD.owner;
      DELETE FROM contracts WHERE owner = OLD.owner;
    END;
  `);
  const present = new Set(
    db
      .getAllSync(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${legacyTables.map(() => "?").join(", ")})`,
        ...legacyTables,
      )
      .map((row) => z.object({ name: z.string() }).parse(row).name),
  );
  db.withTransactionSync(() => {
    if (present.has("pending")) {
      markMoved(db, "pending");
      // An older build may have sent a change already without recording
      // it, so a moved change counts as sent before any load.
      db.runSync(
        "INSERT OR IGNORE INTO pending_v2 (operation_id, owner, at, item) SELECT operation_id, owner, at, json_set(item, '$.sentAt', coalesce(json_extract(item, '$.sentAt'), 0)) FROM pending",
      );
      db.runSync("DELETE FROM pending");
    }
    if (present.has("snapshots")) {
      markMoved(db, "snapshots");
      db.runSync(
        "INSERT INTO snapshots_v2 (owner, records) SELECT owner, records FROM snapshots WHERE true ON CONFLICT(owner) DO UPDATE SET records = excluded.records",
      );
      db.runSync("DELETE FROM snapshots");
    }
    // An account whose marker is gone was signed out by an older build.
    // Drafts left for it now were typed since, so they stay.
    for (const table of ["snapshots_v2", "pending_v2", "contracts"])
      db.runSync(`DELETE FROM ${table} WHERE owner NOT IN (SELECT owner FROM drafts WHERE key = ?)`, recordsMarker);
    // The markers copy the queues as they are after the move.
    for (const row of db.getAllSync("SELECT owner FROM drafts WHERE key = ?", recordsMarker))
      mark(db, z.object({ owner: z.string() }).parse(row).owner);
  });
}

/** Marks the accounts whose rows an older build left in `table`. */
function markMoved(db: Database, table: (typeof legacyTables)[number]) {
  db.runSync(
    `INSERT OR IGNORE INTO drafts (owner, key, value) SELECT DISTINCT owner, ?, '' FROM ${table}`,
    recordsMarker,
  );
}

const recordsRow = z.object({ records: z.string() });
const contractRow = z.object({ contract: z.number().int().positive() });

/** Each account's snapshot, queue and stored contract in `db`. */
export function tableStorage(db: () => Database): SyncStorage {
  const writeRecords = (owner: string, records: unknown) => {
    mark(db(), owner);
    db().runSync(
      "INSERT INTO snapshots_v2 (owner, records) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET records = excluded.records",
      owner,
      JSON.stringify(records),
    );
  };
  return {
    readSnapshot(owner) {
      const row = db().getFirstSync("SELECT records FROM snapshots_v2 WHERE owner = ?", owner);
      return row ? z.array(recordSchema).parse(JSON.parse(recordsRow.parse(row).records)) : null;
    },
    writeSnapshot(owner, records, contract) {
      db().withTransactionSync(() => {
        writeRecords(owner, records);
        db().runSync(
          "INSERT INTO contracts (owner, contract) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET contract = excluded.contract",
          owner,
          contract,
        );
      });
    },
    readPending(owner) {
      return db()
        .getAllSync("SELECT item FROM pending_v2 WHERE owner = ? ORDER BY at, operation_id", owner)
        .map((row): Pending => pendingSchema.parse(JSON.parse(rowSchema.parse(row).item)));
    },
    addPending(owner, item) {
      db().withTransactionSync(() => {
        db().runSync(
          "INSERT INTO pending_v2 (operation_id, owner, at, item) VALUES (?, ?, ?, ?)",
          item.request.operationId,
          owner,
          item.at,
          JSON.stringify(item),
        );
        mark(db(), owner);
      });
    },
    readContract(owner) {
      const row = db().getFirstSync("SELECT contract FROM contracts WHERE owner = ?", owner);
      return row ? contractRow.parse(row).contract : null;
    },
    removePending(owner, operationId) {
      db().withTransactionSync(() => {
        db().runSync("DELETE FROM pending_v2 WHERE owner = ? AND operation_id = ?", owner, operationId);
        mark(db(), owner);
      });
    },
    markSent(owner, item) {
      db().withTransactionSync(() => {
        db().runSync(
          "UPDATE pending_v2 SET item = ? WHERE owner = ? AND operation_id = ?",
          JSON.stringify(item),
          owner,
          item.request.operationId,
        );
        mark(db(), owner);
      });
    },
    acknowledge(owner, operationId, records) {
      db().withTransactionSync(() => {
        db().runSync("DELETE FROM pending_v2 WHERE owner = ? AND operation_id = ?", owner, operationId);
        writeRecords(owner, records);
      });
    },
  };
}

const draftRow = z.object({ key: z.string(), value: z.string() });
const valueRow = z.object({ value: z.string() });

/** Small values kept on this iPhone for one account, such as typed workout fields. */
export function tableDrafts(db: () => Database) {
  return {
    get(owner: string, key: string): string | null {
      const row = db().getFirstSync("SELECT value FROM drafts WHERE owner = ? AND key = ?", owner, key);
      return row ? valueRow.parse(row).value : null;
    },
    set(owner: string, key: string, value: string) {
      db().runSync(
        "INSERT INTO drafts (owner, key, value) VALUES (?, ?, ?) ON CONFLICT(owner, key) DO UPDATE SET value = excluded.value",
        owner,
        key,
        value,
      );
    },
    remove(owner: string, key: string) {
      db().runSync("DELETE FROM drafts WHERE owner = ? AND key = ? AND key <> ?", owner, key, recordsMarker);
    },
    /** Every draft the account keeps on this iPhone, by key, without the records marker. */
    all(owner: string): Record<string, string> {
      const rows = db().getAllSync(
        "SELECT key, value FROM drafts WHERE owner = ? AND key <> ? ORDER BY key",
        owner,
        recordsMarker,
      );
      return Object.fromEntries(
        rows.map((row) => {
          const parsed = draftRow.parse(row);
          return [parsed.key, parsed.value];
        }),
      );
    },
  };
}

/** Deletes everything `db` keeps for the account. */
export function forgetAccountIn(db: Database, owner: string) {
  db.withTransactionSync(() => {
    for (const table of ["snapshots_v2", "pending_v2", "drafts", "contracts"])
      db.runSync(`DELETE FROM ${table} WHERE owner = ?`, owner);
  });
}
