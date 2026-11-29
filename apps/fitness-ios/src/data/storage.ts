import { defaultDatabaseDirectory, openDatabaseSync } from "expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import { FitnessHealth } from "../../modules/fitness-health";
import {
  everyAccountUnsaved,
  forgetAccountIn,
  forgetAccountsIn,
  openTables,
  preparedDatabase,
  tableDrafts,
  tableStorage,
} from "./tables";
import type { SyncStorage } from "./sync-engine";

/**
 * The app's SQLite database. It keeps each account's last loaded records,
 * its queued changes and small per-device drafts, such as typed workout
 * values, and this iPhone's own settings, such as workout reminders. Its
 * directory is excluded from iCloud and computer backups. Signing out
 * deletes the account's rows and keeps the iPhone's settings. `openTables`
 * describes the tables.
 */
const database = preparedDatabase(
  () => openDatabaseSync("fitness.db"),
  (db) => {
    // Excluding is checked natively; a failure keeps the app usable and is tried again on the next launch.
    try {
      if (typeof defaultDatabaseDirectory === "string") FitnessHealth.excludeFromBackup(defaultDatabaseDirectory);
    } catch {
      // The data still works; only its backup status is unchanged.
    }
    openTables(db);
  },
  (db: SQLiteDatabase) => db.closeSync(),
);

export const sqliteStorage: SyncStorage = tableStorage(database);

/** Small values kept on this iPhone for one account, such as typed workout fields. */
export const drafts = tableDrafts(database);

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

/** Deletes everything this iPhone keeps for every account. */
export function forgetEveryAccount() {
  forgetAccountsIn(database());
}

/** The changes and typed values waiting on this iPhone for every account. */
export function unsavedOnThisIPhone() {
  return everyAccountUnsaved(database());
}
