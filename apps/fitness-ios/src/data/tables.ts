import { z } from "zod";
import { recordSchema } from "@bent/fitness-contracts/domain";
import { pendingSchema } from "./sync-engine";
import type { Pending, SyncStorage } from "./sync-engine";

type Value = string | number | null;
/** The synchronous SQLite calls the app makes, as expo-sqlite provides them. */
export type Database = {
  execSync(source: string): void;
  runSync(source: string, ...params: Value[]): unknown;
  getFirstSync(source: string, ...params: Value[]): unknown;
  getAllSync(source: string, ...params: Value[]): unknown[];
  withTransactionSync(task: () => void): void;
};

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
 * Creates the tables, then moves any snapshots and queued changes an older
 * build left into this build's tables, in one transaction. Moving, not
 * copying, means an older build never sends a change this build sent. A
 * queued change keeps its place; a snapshot this build already has for the
 * account stays, since the next load replaces it. Running it again moves
 * only what an older build added since.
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
  `);
  const present = new Set(
    db
      .getAllSync(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${legacyTables.map(() => "?").join(", ")})`,
        ...legacyTables,
      )
      .map((row) => z.object({ name: z.string() }).parse(row).name),
  );
  if (!present.size) return;
  db.withTransactionSync(() => {
    if (present.has("pending")) {
      db.runSync(
        "INSERT OR IGNORE INTO pending_v2 (operation_id, owner, at, item) SELECT operation_id, owner, at, item FROM pending",
      );
      db.runSync("DELETE FROM pending");
    }
    if (present.has("snapshots")) {
      db.runSync("INSERT OR IGNORE INTO snapshots_v2 (owner, records) SELECT owner, records FROM snapshots");
      db.runSync("DELETE FROM snapshots");
    }
  });
}

const rowSchema = z.object({ item: z.string() });
const recordsRow = z.object({ records: z.string() });
const contractRow = z.object({ contract: z.number().int().positive() });

/** Each account's snapshot, queue and stored contract in `db`. */
export function tableStorage(db: () => Database): SyncStorage {
  const writeRecords = (owner: string, records: unknown) =>
    db().runSync(
      "INSERT INTO snapshots_v2 (owner, records) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET records = excluded.records",
      owner,
      JSON.stringify(records),
    );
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
      db().runSync(
        "INSERT INTO pending_v2 (operation_id, owner, at, item) VALUES (?, ?, ?, ?)",
        item.request.operationId,
        owner,
        item.at,
        JSON.stringify(item),
      );
    },
    readContract(owner) {
      const row = db().getFirstSync("SELECT contract FROM contracts WHERE owner = ?", owner);
      return row ? contractRow.parse(row).contract : null;
    },
    removePending(owner, operationId) {
      db().runSync("DELETE FROM pending_v2 WHERE owner = ? AND operation_id = ?", owner, operationId);
    },
    acknowledge(owner, operationId, records) {
      db().withTransactionSync(() => {
        db().runSync("DELETE FROM pending_v2 WHERE owner = ? AND operation_id = ?", owner, operationId);
        writeRecords(owner, records);
      });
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
