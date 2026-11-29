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

/**
 * A checksum of a snapshot's text, to tell an older build's snapshot this
 * build already copied from one that build wrote since.
 */
function snapshotChecksum(text: string) {
  // cyrb53: a fast 53-bit string hash.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)}`;
}

const markerRow = z.object({ value: z.string() });
const markerFields = z.object({ snapshot: z.string().optional() });

/** The checksum of the older build's snapshot the marker says this build copied. */
function copiedSnapshot(db: Database, owner: string) {
  const row = db.getFirstSync("SELECT value FROM drafts WHERE owner = ? AND key = ?", owner, recordsMarker);
  if (!row) return undefined;
  try {
    const parsed = markerFields.safeParse(JSON.parse(markerRow.parse(row).value));
    return parsed.success ? parsed.data.snapshot : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The marker's value for `owner`: a note, the account's queue and the
 * checksum of the older build's snapshot this build last copied.
 */
function markerValue(db: Database, owner: string, snapshot: string | undefined) {
  const pending = db
    .getAllSync("SELECT item FROM pending_v2 WHERE owner = ? ORDER BY at, operation_id", owner)
    .map((row): unknown => JSON.parse(rowSchema.parse(row).item));
  return JSON.stringify({ note: markerNote, pending, ...(snapshot ? { snapshot } : {}) });
}

/**
 * Marks that this build keeps records for `owner`, with the account's
 * current queue. An update, never a delete, so the trigger doesn't fire.
 */
function mark(db: Database, owner: string, snapshot = copiedSnapshot(db, owner)) {
  db.runSync(
    "INSERT INTO drafts (owner, key, value) VALUES (?, ?, ?) ON CONFLICT(owner, key) DO UPDATE SET value = excluded.value",
    owner,
    recordsMarker,
    markerValue(db, owner, snapshot),
  );
}

/**
 * Creates the tables, then takes in what an older build left, in one
 * transaction. Queued changes move: an older build never sends a change
 * this build sent, and each keeps its place. Snapshots are copied and
 * stay, so an older build installed over this one still opens with the
 * records it can read, and the marker keeps the copied snapshot's
 * checksum. A snapshot that differs from it was written by an older build
 * since, so it is newer and replaces this build's; one that matches is
 * left alone. Running it again takes only what an older build added since.
 * Records kept for an account whose marker is gone, because an older
 * build signed it out, are deleted.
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
      db.runSync(
        "INSERT OR IGNORE INTO pending_v2 (operation_id, owner, at, item) SELECT operation_id, owner, at, item FROM pending",
      );
      db.runSync("DELETE FROM pending");
    }
    if (present.has("snapshots")) {
      markMoved(db, "snapshots");
      for (const row of db.getAllSync("SELECT owner, records FROM snapshots")) {
        const legacy = z.object({ owner: z.string(), records: z.string() }).parse(row);
        const checksum = snapshotChecksum(legacy.records);
        if (copiedSnapshot(db, legacy.owner) === checksum) continue;
        db.runSync(
          "INSERT INTO snapshots_v2 (owner, records) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET records = excluded.records",
          legacy.owner,
          legacy.records,
        );
        mark(db, legacy.owner, checksum);
      }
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
    writeSnapshot(owner, records, contract, settled = []) {
      db().withTransactionSync(() => {
        for (const operationId of settled)
          db().runSync("DELETE FROM pending_v2 WHERE owner = ? AND operation_id = ?", owner, operationId);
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
    updatePending(owner, item) {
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

const accountTables = ["snapshots_v2", "pending_v2", "drafts", "contracts"];
/** This build's account tables and the older build's that `db` has. */
function tablesWithAccounts(db: Database) {
  const legacy = db
    .getAllSync(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${legacyTables.map(() => "?").join(", ")})`,
      ...legacyTables,
    )
    .map((row) => z.object({ name: z.string() }).parse(row).name);
  return [...accountTables, ...legacy];
}

/** Deletes everything `db` keeps for the account, an older build's copy included. */
export function forgetAccountIn(db: Database, owner: string) {
  const tables = tablesWithAccounts(db);
  db.withTransactionSync(() => {
    for (const table of tables) db.runSync(`DELETE FROM ${table} WHERE owner = ?`, owner);
  });
}

/**
 * Deletes everything `db` keeps for every account, or with `keep`, for
 * every account but that one. Device values stay.
 */
export function forgetAccountsIn(db: Database, keep?: string) {
  const tables = tablesWithAccounts(db);
  db.withTransactionSync(() => {
    for (const table of tables)
      if (keep === undefined) db.runSync(`DELETE FROM ${table}`);
      else db.runSync(`DELETE FROM ${table} WHERE owner <> ?`, keep);
  });
}
