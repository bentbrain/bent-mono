import { Database as SQLite } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import type { RecordEntry } from "@bent/fitness-contracts/domain";
import { Session } from "../src/account/session";
import type { OAuthClient, SecretStore } from "../src/account/session";
import {
  accountErrorSignOutNote,
  openSavedSignIn,
  signOutAndForget,
  signOutFromAccountError,
  signOutRetryFailedNote,
  signOutUnfinishedNote,
} from "../src/account/sign-out";
import type { DeviceCleanup } from "../src/account/sign-out";
import {
  forgetAccountIn,
  openTables,
  tableCleanupRequests,
  tableDrafts,
  tableSignOutRecord,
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
    snapshots: owners("snapshots_v5"),
    pending: owners("pending_v5"),
    drafts: owners("drafts"),
    contracts: owners("contracts_v5"),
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
      steps.push(`forget ${owner}`);
      forgetAccountIn(db, owner);
    },
    clearPickerCopies: () => void steps.push("picker copies"),
    clearExports: () => void steps.push("exports"),
    clearImages: async () => void steps.push("images"),
    clearWidget: async () => {
      steps.push("widget");
      return widget;
    },
  };
  return { cleanup, steps };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("signing out", () => {
  for (const owner of ["user_a", null])
    test(`from the account error screen, it ends the sign-in and deletes no rows (${owner ? "account named" : "no account named yet"})`, async () => {
      const { kept } = device();
      const before = kept();
      const { session, values } = await signedIn(owner);
      await signOutFromAccountError(session);
      await settled();
      expect(session.getState()).toEqual({ status: "signedOut" });
      expect(values.size).toBe(0);
      expect(kept()).toEqual(before);
    });

  test("the account error screen says where its sign-out leaves this iPhone's data", async () => {
    expect(accountErrorSignOutNote).toBe(
      "Signing out here leaves your saved Fitness data on this iPhone; to remove it, sign in and sign out from Settings.",
    );
    const app = await Bun.file(new URL("../src/App.tsx", import.meta.url)).text();
    const screen = app.slice(app.indexOf("function FindAccount()"));
    expect(screen).toContain(
      '<Button label="Sign out" tone="plain" onPress={() => void signOutFromAccountError(session)} />',
    );
    expect(screen).toContain("{accountErrorSignOutNote}");
  });

  test("from Settings, it deletes the signed-in account's data and stops syncing first", async () => {
    const { db, kept } = device();
    const { session } = await signedIn("user_a");
    const { cleanup, steps } = cleanupOf(db);
    const requests = tableCleanupRequests(() => db);
    await signOutAndForget(session, "user_a", cleanup, requests, () => void steps.push("stop sync"));
    expect(steps).toEqual(["stop sync", "forget user_a", "picker copies", "exports", "images", "widget"]);
    expect(requests.list()).toEqual([]);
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
    const { session } = await signedIn("user_a");
    await signOutAndForget(
      session,
      "user_a",
      cleanupOf(db, "failed").cleanup,
      tableCleanupRequests(() => db),
    );
    expect(session.getState()).toEqual({
      status: "signedOut",
      message:
        "You're signed out, but some of your data on this iPhone could not be removed yet. Fitness tries again each time you open it.",
    });
  });

  test("from Settings, when the Keychain refuses, the account's data is deleted and the record outlasts it", async () => {
    const { db, kept } = device();
    const values = new Map([
      [keys.refresh, "saved"],
      [keys.owner, "user_a"],
    ]);
    let failing = true;
    const secrets: SecretStore = {
      get: async (key) => values.get(key) ?? null,
      set: async (key, value) => void values.set(key, value),
      remove: async (key) => {
        if (failing) throw new Error("The Keychain could not delete the item.");
        values.delete(key);
      },
    };
    const record = tableSignOutRecord(() => db);
    const session = new Session(oauth, secrets, () => 1_000_000, record);
    await session.restore();
    const { cleanup } = cleanupOf(db);
    expect(
      await signOutAndForget(
        session,
        "user_a",
        cleanup,
        tableCleanupRequests(() => db),
      ),
    ).toBe(true);
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(kept().snapshots).toEqual(["user_b"]);
    expect(record.pending()).toBe(true);

    // The record is in the database, so a relaunch doesn't open the account.
    const relaunched = new Session(
      oauth,
      secrets,
      () => 1_000_000,
      tableSignOutRecord(() => db),
    );
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    failing = false;
    expect(await relaunched.finishSignOut()).toBe(true);
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    expect(values.size).toBe(0);
    expect(record.pending()).toBe(false);
    expect(kept().device).toEqual([{ key: "reminders" }]);
  });

  test("the unfinished sign-out screen says the account stays closed and offers Try again", async () => {
    expect(signOutUnfinishedNote).toBe(
      "Fitness couldn't remove your sign-in from this iPhone, so your account stays closed until it can. The app tries again each time you open it.",
    );
    expect(signOutRetryFailedNote).toBe("Your sign-in is still on this iPhone. Try again in a moment.");
    const app = await Bun.file(new URL("../src/App.tsx", import.meta.url)).text();
    expect(app).toContain('case "signOutUnfinished":\n      return <SignOutUnfinished />;');
    const screen = app.slice(app.indexOf("function SignOutUnfinished()"), app.indexOf("function SignedIn()"));
    expect(screen).toContain("Sign-out didn't finish");
    expect(screen).toContain("{signOutUnfinishedNote}");
    expect(screen).toContain("await session.finishSignOut()");
    // Coming back to the foreground while signed out tries again.
    expect(app).toContain("void session.finishSignOut();");
  });

  test("a different account signing in after a sign-in ended doesn't see the previous one's data", () => {
    const { db, kept } = device();
    const storage = tableStorage(() => db);
    storage.writeSnapshot("user_b", [], 5);
    expect(storage.readSnapshot("user_b")).toEqual([]);
    expect(storage.readPending("user_b")).toHaveLength(1);
    expect(tableDrafts(() => db).all("user_b")).toEqual({ typed: "12" });
    expect(kept().snapshots).toEqual(["user_a", "user_b"]);
  });
});

/** A Keychain in memory that a relaunch reads again, with deletions that can be refused. */
function keychain(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  const faults = { remove: false };
  const secrets: SecretStore = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    remove: async (key) => {
      if (faults.remove) throw new Error("The Keychain could not delete the item.");
      values.delete(key);
    },
  };
  return { values, faults, secrets };
}

/** The app opening on `db` and `secrets`, as a relaunch does. */
async function relaunch(db: Database, secrets: SecretStore, widget = "cleared") {
  const session = new Session(
    oauth,
    secrets,
    () => 1_000_000,
    tableSignOutRecord(() => db),
  );
  const { cleanup, steps } = cleanupOf(db, widget);
  const states: string[] = [];
  session.subscribe(() => void states.push(session.getState().status));
  await openSavedSignIn(
    session,
    tableCleanupRequests(() => db),
    cleanup,
  );
  return { session, steps, states };
}

describe("a sign-out that iOS ends midway", () => {
  test("is finished at the next launch: the account's data is deleted before any screen shows it", async () => {
    const { db, kept } = device();
    const { secrets, values } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const session = new Session(
      oauth,
      secrets,
      () => 1_000_000,
      tableSignOutRecord(() => db),
    );
    await session.restore();
    // iOS ends the app once the sign-in is removed, before the data is deleted.
    let interrupted!: () => void;
    const stopped = new Promise<void>((resolve) => (interrupted = resolve));
    void signOutAndForget(
      { signOut: () => session.signOut(() => (interrupted(), new Promise<void>(() => undefined))) },
      "user_a",
      cleanupOf(db).cleanup,
      tableCleanupRequests(() => db),
    );
    await stopped;
    expect(values.has(keys.refresh)).toBe(false);
    expect(kept().snapshots).toEqual(["user_a", "user_b"]);

    const { session: relaunched, steps, states } = await relaunch(db, secrets);
    expect(steps).toEqual(["forget user_a", "picker copies", "exports", "images", "widget"]);
    // The app showed only its opening and signing-out screens before the sign-in screen.
    expect(states).toEqual(["signingOut", "signedOut"]);
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    expect(kept()).toMatchObject({
      snapshots: ["user_b"],
      pending: ["user_b"],
      drafts: ["user_b"],
      contracts: ["user_b"],
      olderSnapshots: ["user_b"],
      device: [{ key: "reminders" }],
    });
    // Nothing is left to do at the launch after.
    const next = await relaunch(db, secrets);
    expect(next.steps).toEqual([]);
  });

  test("before the sign-in was removed, the next launch ends the sign-in instead of opening it", async () => {
    const { db, kept } = device();
    const { secrets, values } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    // The request is saved first; iOS ends the app before the Keychain changes.
    tableCleanupRequests(() => db).add("user_a");
    const { session } = await relaunch(db, secrets);
    expect(session.getState()).toEqual({ status: "signedOut" });
    // Clerk revokes the token, so the copy kept to revoke goes too.
    await settled();
    expect(values.size).toBe(0);
    expect(kept().snapshots).toEqual(["user_b"]);
  });

  test("when the Keychain refuses at that launch, the account stays closed and its data is deleted", async () => {
    const { db, kept } = device();
    const { secrets, faults } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    tableCleanupRequests(() => db).add("user_a");
    faults.remove = true;
    const { session } = await relaunch(db, secrets);
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(kept().snapshots).toEqual(["user_b"]);
    expect(tableCleanupRequests(() => db).list()).toEqual([]);
    // Each later launch keeps it closed until the deletion succeeds.
    const again = await relaunch(db, secrets);
    expect(again.session.getState()).toEqual({ status: "signOutUnfinished" });
    faults.remove = false;
    expect(await again.session.finishSignOut()).toBe(true);
    expect(again.session.getState()).toEqual({ status: "signedOut" });
  });

  test("data a sign-out couldn't delete is deleted at a later launch without ending a newer sign-in", async () => {
    const { db, kept } = device();
    const { secrets } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const requests = tableCleanupRequests(() => db);
    const session = new Session(
      oauth,
      secrets,
      () => 1_000_000,
      tableSignOutRecord(() => db),
    );
    await session.restore();
    // The data goes, but the widget still shows the account.
    expect(await signOutAndForget(session, "user_a", cleanupOf(db, "failed").cleanup, requests)).toBe(false);
    expect(requests.list()).toEqual([{ owner: "user_a", signOut: false }]);

    // Another account signs in before the next launch.
    await session.signIn();
    await session.setOwner("user_b", session.generation());
    const { session: relaunched, steps } = await relaunch(db, secrets);
    expect(steps).toEqual(["forget user_a", "picker copies", "exports", "images", "widget"]);
    expect(relaunched.getState()).toEqual({ status: "signedIn", owner: "user_b" });
    expect(requests.list()).toEqual([]);
    expect(kept().snapshots).toEqual(["user_b"]);
  });

  test("an account that opens again keeps its data", async () => {
    const { db } = device();
    const requests = tableCleanupRequests(() => db);
    requests.add("user_a");
    requests.opened("user_a");
    // A request still ending the sign-out isn't dropped.
    expect(requests.list()).toEqual([{ owner: "user_a", signOut: true }]);
    requests.signedOut("user_a");
    requests.opened("user_a");
    expect(requests.list()).toEqual([]);
  });

  test("the app opens through the cleanup requests at launch and retries them in the foreground", async () => {
    const app = await Bun.file(new URL("../src/App.tsx", import.meta.url)).text();
    expect(app).not.toContain("session.restore()");
    expect(app).toContain("void openSavedAccount();");
    expect(app).toContain("void retryDeviceCleanup();");
    const provider = await Bun.file(new URL("../src/account/AccountProvider.tsx", import.meta.url)).text();
    expect(provider).toContain("cleanupRequests.opened(owner);");
  });
});
