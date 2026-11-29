import { Database as SQLite } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import type { RecordEntry } from "@bent/fitness-contracts/domain";
import { Session } from "../src/account/session";
import type { OAuthClient, SecretStore } from "../src/account/session";
import { confirmSignOut, signOutAndForget } from "../src/account/sign-out";
import type { DeviceCleanup, SignOutChoice } from "../src/account/sign-out";
import { signOutMessage } from "../src/screens/settings/rules";
import {
  everyAccountUnsaved,
  forgetAccountIn,
  forgetAccountsIn,
  openTables,
  tableDrafts,
  tableStorage,
} from "../src/data/tables";
import type { Database } from "../src/data/tables";
import type { Pending } from "../src/data/sync-engine";

const keys = { refresh: "fitness.account.refresh.v1", owner: "fitness.account.owner.v1" };
const records: RecordEntry[] = [
  {
    id: settingsId,
    revision: 1,
    data: defaultSettings("2026-11-02", "Australia/Brisbane"),
    updatedAt: "2026-11-20T00:00:00.000Z",
  },
];
const change = (operationId: string): Pending => ({
  request: { operationId, id: crypto.randomUUID(), revision: 0, data: { kind: "weight", date: "2026-11-20", kg: 80 } },
  at: 1,
});

const oauth: OAuthClient = {
  authorize: async () => ({ accessToken: "access", refreshToken: "refresh-new", expiresAt: null }),
  refresh: async () => ({ accessToken: "access", refreshToken: "refresh", expiresAt: null }),
  revoke: async () => undefined,
};

/** A signed-in session whose Keychain holds `owner`, or no owner yet. */
async function signedIn(owner: string | null) {
  const values = new Map<string, string>([[keys.refresh, "saved"]]);
  if (owner) values.set(keys.owner, owner);
  const secrets: SecretStore = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    remove: async (key) => void values.delete(key),
  };
  const session = new Session(oauth, secrets, () => 1_000_000);
  await session.restore();
  return { session, values };
}

/** An iPhone with records, queues and drafts for two accounts, and an older build's copy. */
function device() {
  const sqlite = new SQLite(":memory:");
  sqlite.exec(`
    CREATE TABLE snapshots (owner TEXT PRIMARY KEY NOT NULL, records TEXT NOT NULL);
    CREATE TABLE pending (operation_id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL);
  `);
  for (const owner of ["user_a", "user_b"])
    sqlite.query("INSERT INTO snapshots (owner, records) VALUES (?, ?)").run(owner, JSON.stringify(records));
  const db: Database = {
    execSync: (source) => void sqlite.exec(source),
    runSync: (source, ...params) => sqlite.query(source).run(...params),
    getFirstSync: (source, ...params) => sqlite.query(source).get(...params) ?? null,
    getAllSync: (source, ...params) => sqlite.query(source).all(...params),
    withTransactionSync: (task) => sqlite.transaction(task)(),
  };
  openTables(db);
  const storage = tableStorage(() => db);
  const drafts = tableDrafts(() => db);
  for (const owner of ["user_a", "user_b"]) {
    storage.writeSnapshot(owner, records, 5);
    storage.addPending(owner, change(crypto.randomUUID()));
    drafts.set(owner, "typed", "12");
  }
  db.runSync("INSERT INTO device (key, value) VALUES ('reminders', 'on')");
  const owners = (table: string) =>
    (sqlite.query(`SELECT DISTINCT owner FROM ${table} ORDER BY owner`).all() as { owner: string }[]).map(
      (row) => row.owner,
    );
  const kept = () => ({
    snapshots: owners("snapshots_v2"),
    pending: owners("pending_v2"),
    drafts: owners("drafts"),
    contracts: owners("contracts"),
    olderSnapshots: owners("snapshots"),
    device: sqlite.query("SELECT key FROM device").all(),
  });
  return { db, kept };
}

/** The cleanup Settings and the account error screen run, over `db`, recording each step. */
function cleanupOf(db: Database, widget = "cleared") {
  const steps: string[] = [];
  const cleanup: DeviceCleanup = {
    forget: (owner) => {
      steps.push(`forget ${owner ?? "every account"}`);
      if (owner) forgetAccountIn(db, owner);
      else forgetAccountsIn(db);
    },
    clearPickerCopies: () => void steps.push("picker copies"),
    clearImages: async () => void steps.push("images"),
    clearWidget: async () => {
      steps.push("widget");
      return widget;
    },
  };
  return { cleanup, steps };
}

describe("signing out", () => {
  test("from the screen shown when an account doesn't open, it deletes every account's data on this iPhone", async () => {
    const { db, kept } = device();
    // The sign-in's account isn't known yet.
    const { session, values } = await signedIn(null);
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    const { cleanup, steps } = cleanupOf(db);
    await signOutAndForget(session, null, cleanup);
    expect(session.getState()).toEqual({ status: "signedOut" });
    expect(values.size).toBe(0);
    expect(steps).toEqual(["forget every account", "picker copies", "images", "widget"]);
    expect(kept()).toEqual({
      snapshots: [],
      pending: [],
      drafts: [],
      contracts: [],
      olderSnapshots: [],
      // This iPhone's own settings stay.
      device: [{ key: "reminders" }],
    });
  });

  test("from Settings, it deletes the signed-in account's data and stops syncing first", async () => {
    const { db, kept } = device();
    const { session } = await signedIn("user_a");
    const { cleanup, steps } = cleanupOf(db);
    await signOutAndForget(session, "user_a", cleanup, () => void steps.push("stop sync"));
    expect(steps).toEqual(["stop sync", "forget user_a", "picker copies", "images", "widget"]);
    expect(kept()).toMatchObject({
      snapshots: ["user_b"],
      pending: ["user_b"],
      drafts: ["user_b"],
      contracts: ["user_b"],
      olderSnapshots: ["user_b"],
    });
  });

  test("says what was left when a step fails", async () => {
    const { db } = device();
    const { session } = await signedIn(null);
    await signOutAndForget(session, null, cleanupOf(db, "failed").cleanup);
    expect(session.getState()).toEqual({
      status: "signedOut",
      message:
        "You're signed out, but some of your data on this iPhone could not be removed. Sign in and out again to remove it.",
    });
  });

  test("a different account signing in after a sign-in ended doesn't see the previous one's data", () => {
    const { db, kept } = device();
    // Clerk ended user_a's sign-in, so its data stays for user_a to sign
    // back in to. user_b signs in; the data is kept by account.
    const storage = tableStorage(() => db);
    storage.writeSnapshot("user_b", [], 5);
    expect(storage.readSnapshot("user_b")).toEqual([]);
    expect(storage.readPending("user_b")).toHaveLength(1);
    expect(tableDrafts(() => db).all("user_b")).toEqual({ typed: "12" });
    expect(kept().snapshots).toEqual(["user_a", "user_b"]);
  });

  test("the account error screen signs out at once when nothing waits on this iPhone", () => {
    const steps: string[] = [];
    confirmSignOut({
      unsaved: 0,
      message: signOutMessage(0),
      ask: () => void steps.push("asked"),
      exportPending: () => void steps.push("exported"),
      signOut: () => void steps.push("signed out"),
    });
    expect(steps).toEqual(["signed out"]);
  });

  test("the account error screen asks first, as Settings does, when any account has changes or typed values waiting", () => {
    const { db } = device();
    const unsaved = everyAccountUnsaved(db);
    // A queued change and a typed value for each of the two accounts.
    expect(unsaved.count).toBe(4);
    const asked: { title: string; message: string; choices: SignOutChoice[] }[] = [];
    const steps: string[] = [];
    confirmSignOut({
      unsaved: unsaved.count,
      message: signOutMessage(unsaved.count),
      ask: (title, message, choices) => void asked.push({ title, message, choices }),
      exportPending: () => void steps.push("exported"),
      signOut: () => void steps.push("signed out"),
    });
    expect(steps).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.title).toBe("Sign out of bent Fitness?");
    expect(asked[0]?.message).toBe(
      "4 changes on this iPhone have not synced and will be deleted. Export pending changes first to keep them. Your saved data stays in your Fitness account. Apple Health sync stays connected until you disconnect it under Apple Health.",
    );
    expect(asked[0]?.choices.map((c) => [c.label, c.style])).toEqual([
      ["Cancel", "cancel"],
      ["Export pending changes", undefined],
      ["Sign out", "destructive"],
    ]);
    asked[0]?.choices[1]?.run?.();
    asked[0]?.choices[2]?.run?.();
    expect(steps).toEqual(["exported", "signed out"]);
    // The export holds every account's queue and typed values, in the
    // format Settings exports, naming the account where two share a key.
    const exported = JSON.parse(unsaved.export()) as {
      format: string;
      pending: Pending[];
      typed: Record<string, string>;
    };
    expect(exported.format).toBe("fitness-pending-v1");
    expect(exported.pending).toHaveLength(2);
    expect(exported.typed).toEqual({ "user_a:typed": "12", "user_b:typed": "12" });
  });
});
