import { defaultDatabaseDirectory, openDatabaseSync } from "expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import { z } from "zod";
import { FitnessHealth } from "../../modules/fitness-health";
import { forgetAccountIn, openTables, tableStorage } from "./tables";
import type { SyncStorage } from "./sync-engine";

/**
 * The app's SQLite database. It keeps each account's last loaded records,
 * its queued changes and small per-device drafts, such as typed workout
 * values, and this iPhone's own settings, such as workout reminders. Its
 * directory is excluded from iCloud and computer backups. Signing out
 * deletes the account's rows and keeps the iPhone's settings. `openTables`
 * describes the tables.
 */
let db: SQLiteDatabase | undefined;
function database() {
  if (db) return db;
  db = openDatabaseSync("fitness.db");
  // Excluding is checked natively; a failure keeps the app usable and is tried again on the next launch.
  try {
    if (typeof defaultDatabaseDirectory === "string") FitnessHealth.excludeFromBackup(defaultDatabaseDirectory);
  } catch {
    // The data still works; only its backup status is unchanged.
  }
  openTables(db);
  return db;
}

const draftRow = z.object({ key: z.string(), value: z.string() });

export const sqliteStorage: SyncStorage = tableStorage(database);

/** Small values kept on this iPhone for one account, such as typed workout fields. */
export const drafts = {
  get(owner: string, key: string): string | null {
    return (
      database().getFirstSync<{ value: string }>("SELECT value FROM drafts WHERE owner = ? AND key = ?", owner, key)
        ?.value ?? null
    );
  },
  set(owner: string, key: string, value: string) {
    database().runSync(
      "INSERT INTO drafts (owner, key, value) VALUES (?, ?, ?) ON CONFLICT(owner, key) DO UPDATE SET value = excluded.value",
      owner,
      key,
      value,
    );
  },
  remove(owner: string, key: string) {
    database().runSync("DELETE FROM drafts WHERE owner = ? AND key = ?", owner, key);
  },
  /** Every draft the account keeps on this iPhone, by key. */
  all(owner: string): Record<string, string> {
    const rows = database().getAllSync("SELECT key, value FROM drafts WHERE owner = ? ORDER BY key", owner);
    return Object.fromEntries(
      rows.map((row) => {
        const parsed = draftRow.parse(row);
        return [parsed.key, parsed.value];
      }),
    );
  },
};

/** Settings for this iPhone, whichever account is signed in. */
export const deviceValues = {
  get(key: string): string | null {
    return database().getFirstSync<{ value: string }>("SELECT value FROM device WHERE key = ?", key)?.value ?? null;
  },
  set(key: string, value: string) {
    database().runSync(
      "INSERT INTO device (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  },
};

/** Deletes everything this iPhone keeps for the account. */
export function forgetAccount(owner: string) {
  forgetAccountIn(database(), owner);
}
