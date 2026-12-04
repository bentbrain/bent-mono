import { defaultDatabaseDirectory, openDatabaseSync } from "expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import type { DeletionHandoff } from "../account/deletion-handoff";
import { FitnessHealth } from "../../modules/fitness-health";
import {
  forgetAccountIn,
  openTables,
  preparedDatabase,
  tableCleanupRequests,
  tableDrafts,
  tableSignOutRecord,
  tableStorage,
} from "./tables";
import type { SyncStorage } from "./sync-engine";

/**
 * The app's SQLite database. It keeps each account's last loaded records,
 * its queued changes and small per-device drafts, such as typed workout
 * values, and this iPhone's own settings, such as workout reminders. Its
 * directory is excluded from iCloud and computer backups. Signing out from
 * Settings deletes the account's rows and keeps the iPhone's settings. `openTables`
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

/** Set while a sign-out's refresh token may still be in the Keychain. */
export const signOutRecord = tableSignOutRecord(database);

/** Accounts whose data on this iPhone signing out still has to delete. */
export const cleanupRequests = tableCleanupRequests(database);

const handoffListeners = new Set<() => void>();
export const deletionHandoffs = {
  subscribe(listener: () => void) {
    handoffListeners.add(listener);
    return () => {
      handoffListeners.delete(listener);
    };
  },
  read(owner: string) {
    return database().getFirstSync<DeletionHandoff>(
      "SELECT owner, state FROM deletion_handoffs WHERE owner = ?",
      owner,
    );
  },
  list() {
    return database().getAllSync<DeletionHandoff>("SELECT owner, state FROM deletion_handoffs ORDER BY rowid DESC");
  },
  save({ owner, state }: DeletionHandoff) {
    database().runSync("INSERT INTO deletion_handoffs (owner, state) VALUES (?, ?)", owner, state);
    for (const listener of handoffListeners) listener();
  },
  remove({ owner, state }: DeletionHandoff) {
    database().runSync("DELETE FROM deletion_handoffs WHERE owner = ? AND state = ?", owner, state);
    for (const listener of handoffListeners) listener();
  },
};

/** Deletes everything this iPhone keeps for the account; `also` runs in the same transaction. */
export function forgetAccount(owner: string, also?: () => void) {
  forgetAccountIn(database(), owner, also);
}
