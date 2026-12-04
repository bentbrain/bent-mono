import { Database as SQLite } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import type { Mutation, RecordEntry } from "@bent/fitness-contracts/domain";
import { Session } from "../src/account/session";
import type { OAuthClient, SecretStore } from "../src/account/session";
import {
  accountErrorSignOutNote,
  beforeSignIn,
  finishDeviceCleanup,
  forgetDeviceAccount,
  keepAccountData,
  noCleanupRequest,
  openSavedSignIn,
  SignOutNotStarted,
  signOutAndForget,
  signOutFromAccountError,
  signOutRetryFailedNote,
  signOutUnfinishedNote,
} from "../src/account/sign-out";
import type { CleanupRequests, DeviceCleanup } from "../src/account/sign-out";
import {
  forgetAccountIn,
  openTables,
  tableCleanupRequests,
  tableDrafts,
  tableSignOutRecord,
  tableStorage,
} from "../src/data/tables";
import type { Database } from "../src/data/tables";
import { SyncEngine } from "../src/data/sync-engine";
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
    forget: (owner, also) => {
      steps.push(`forget ${owner}`);
      forgetAccountIn(db, owner, also);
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
    // Exports stop before syncing does and before the sign-in is removed.
    expect(steps).toEqual(["exports", "stop sync", "forget user_a", "picker copies", "exports", "images", "widget"]);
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
    // The cleanup request stays until a retry sees the sign-in gone.
    const requests = tableCleanupRequests(() => db);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: true }]);
    expect(await finishDeviceCleanup(requests, cleanup, () => true)).toBe(true);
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

/** Cleanup requests whose named changes can be made to fail. */
function faulty(requests: CleanupRequests) {
  const faults = new Set<keyof CleanupRequests>();
  const check = (name: keyof CleanupRequests) => {
    if (faults.has(name)) throw new Error("The database is busy.");
  };
  const wrapped: CleanupRequests = {
    list: () => (check("list"), requests.list()),
    add: (owner, tag) => (check("add"), requests.add(owner, tag)),
    signedOut: (request) => (check("signedOut"), requests.signedOut(request)),
    rowsDeleted: (request) => (check("rowsDeleted"), requests.rowsDeleted(request)),
    ending: (request, token) => (check("ending"), requests.ending(request, token)),
    remove: (request) => (check("remove"), requests.remove(request)),
  };
  return Object.assign(wrapped, { faults });
}

/** Requests whose marks change nothing, as when the database ignores the write. */
function faultyMarks(requests: CleanupRequests): CleanupRequests {
  return { ...requests, signedOut: () => undefined };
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
      {
        getState: session.getState,
        savedFingerprint: session.savedFingerprint,
        signOut: () => session.signOut(() => (interrupted(), new Promise<void>(() => undefined))),
      },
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
    // The request stays while the sign-in does.
    expect(tableCleanupRequests(() => db).list()).toMatchObject([{ owner: "user_a", signOut: true }]);
    // Each later launch keeps it closed until the deletion succeeds.
    const again = await relaunch(db, secrets);
    expect(again.session.getState()).toEqual({ status: "signOutUnfinished" });
    faults.remove = false;
    expect(await again.session.finishSignOut()).toBe(true);
    expect(again.session.getState()).toEqual({ status: "signedOut" });
    // The next foreground retry, with the sign-in gone, drops the request.
    expect(
      await finishDeviceCleanup(
        tableCleanupRequests(() => db),
        cleanupOf(db).cleanup,
        () => true,
      ),
    ).toBe(true);
    expect(tableCleanupRequests(() => db).list()).toEqual([]);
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
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: false }]);

    // Another account signs in before the next launch.
    beforeSignIn(requests);
    await session.signIn();
    await session.setOwner("user_b", session.generation());
    const { session: relaunched, steps } = await relaunch(db, secrets);
    // The account's rows are already gone, so only the rest is cleared again.
    expect(steps).toEqual(["picker copies", "exports", "images", "widget"]);
    expect(relaunched.getState()).toEqual({ status: "signedIn", owner: "user_b" });
    expect(requests.list()).toEqual([]);
    expect(kept().snapshots).toEqual(["user_b"]);
  });

  test("when the request can't be saved, signing out doesn't start and nothing changes", async () => {
    const { db, kept } = device();
    const before = kept();
    const { session, values } = await signedIn("user_a");
    const requests = faulty(tableCleanupRequests(() => db));
    requests.faults.add("add");
    const { cleanup, steps } = cleanupOf(db);
    await expect(
      signOutAndForget(session, "user_a", cleanup, requests, () => void steps.push("stop sync")),
    ).rejects.toThrow(SignOutNotStarted);
    expect(steps).toEqual([]);
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    expect(values.get(keys.refresh)).toBe("saved");
    expect(kept()).toEqual(before);
    expect(new SignOutNotStarted().message).toBe(
      "Fitness couldn't update this iPhone's storage, so you're still signed in. Try again.",
    );
  });

  test("the request outlasts a sign-in the Keychain keeps, even with no other record of the sign-out", async () => {
    const { db, kept } = device();
    const { secrets, values, faults } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    // The sign-out record can't be written either, so the request is the only durable record.
    const record = tableSignOutRecord(() => db);
    const unwritable = {
      pending: record.pending,
      set: () => {
        throw new Error("The database is busy.");
      },
      clear: record.clear,
    };
    const writes = { set: secrets.set };
    secrets.set = async (key, value) => {
      if (key === keys.refresh) throw new Error("The Keychain could not save the item.");
      return writes.set(key, value);
    };
    faults.remove = true;
    const session = new Session(oauth, secrets, () => 1_000_000, unwritable);
    await session.restore();
    const requests = tableCleanupRequests(() => db);
    expect(await signOutAndForget(session, "user_a", cleanupOf(db).cleanup, requests)).toBe(true);
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(kept().snapshots).toEqual(["user_b"]);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: true }]);

    // A foreground retry deletes data again but keeps the request while the sign-in stays.
    expect(await finishDeviceCleanup(requests, cleanupOf(db).cleanup, () => false)).toBe(true);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: true }]);

    // A relaunch ends the sign-in rather than opening it.
    expect(values.get(keys.refresh)).toBe("saved");
    const { session: relaunched } = await relaunch(db, secrets);
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    faults.remove = false;
    const next = await relaunch(db, secrets);
    expect(next.session.getState()).toEqual({ status: "signedOut" });
    expect(requests.list()).toEqual([]);
  });

  test("a cleanup value this build can't read asks to sign out under a new ID, which sign-in can mark", () => {
    const { db } = device();
    db.runSync("INSERT INTO device (key, value) VALUES ('account-cleanup:user_a', ?)", "data:not\nan id");
    const requests = tableCleanupRequests(() => db);
    const [request] = requests.list();
    if (!request) throw new Error("The request should be listed.");
    expect(request).toMatchObject({ owner: "user_a", signOut: true });
    expect(request.id).toMatch(/^[0-9a-f-]{36}$/);
    beforeSignIn(requests);
    expect(requests.list()).toEqual([{ owner: "user_a", id: request.id, signOut: false, rows: true, token: null }]);
    // While a mark doesn't take, the sign-in waits.
    db.runSync("INSERT INTO device (key, value) VALUES ('account-cleanup:user_b', '')");
    expect(() => beforeSignIn(faultyMarks(requests))).toThrow("Sign-in didn't finish. Try again.");
    beforeSignIn(requests);
    expect(requests.list().every((item) => !item.signOut)).toBe(true);
  });

  test("signing out keeps going when the requests can't be read again, and drops its own by ID", async () => {
    const { db, kept } = device();
    const { session } = await signedIn("user_a");
    const requests = faulty(tableCleanupRequests(() => db));
    const { cleanup } = cleanupOf(db);
    const signingOut = signOutAndForget(session, "user_a", cleanup, requests);
    requests.faults.add("list");
    expect(await signingOut).toBe(true);
    expect(session.getState()).toEqual({ status: "signedOut" });
    requests.faults.delete("list");
    expect(requests.list()).toEqual([]);
    expect(kept().snapshots).toEqual(["user_b"]);
  });

  test("a step that fails doesn't stop the steps after it, and the failures are reported together", async () => {
    const { db, kept } = device();
    const { cleanup, steps } = cleanupOf(db, "failed");
    const failing: DeviceCleanup = {
      ...cleanup,
      clearPickerCopies: () => {
        steps.push("picker copies");
        throw new Error("The folder could not be deleted.");
      },
    };
    const forgetting = forgetDeviceAccount("user_a", failing);
    await expect(forgetting).rejects.toThrow(
      "Some of this iPhone's data could not be removed. The folder could not be deleted. The widget still shows account data. Try again.",
    );
    expect(steps).toEqual(["forget user_a", "picker copies", "exports", "images", "widget"]);
    expect(kept().snapshots).toEqual(["user_b"]);
  });

  test("a malformed value of any type under a cleanup key is rewritten, so launch and sign-in go on", async () => {
    const { db } = device();
    db.execSync("INSERT INTO device (key, value) VALUES ('account-cleanup:user_a', x'00ff')");
    const requests = tableCleanupRequests(() => db);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: true }]);
    beforeSignIn(requests);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: false }]);
    const { secrets } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_b" });
    const { session } = await relaunch(db, secrets);
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_b" });
    expect(requests.list()).toEqual([]);
  });

  test("a sign-in and export that start between cleanup steps stop the retry before it touches them", async () => {
    const { db, kept } = device();
    const requests = tableCleanupRequests(() => db);
    for (const owner of ["user_a", "user_b"]) requests.signedOut(requests.add(owner));
    const { cleanup, steps } = cleanupOf(db);
    let signedOut = true;
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => (resume = resolve));
    let reached!: () => void;
    const atWidget = new Promise<void>((resolve) => (reached = resolve));
    const retry = finishDeviceCleanup(
      requests,
      {
        ...cleanup,
        clearWidget: async () => {
          steps.push("widget");
          reached();
          await paused;
          return "cleared";
        },
        active: () => signedOut,
      },
      () => signedOut,
    );
    await atWidget;
    // A sign-in starts and its account exports a file.
    signedOut = false;
    steps.push("new sign-in exports");
    resume();
    expect(await retry).toBe(false);
    expect(steps).toEqual(["forget user_a", "picker copies", "exports", "images", "widget", "new sign-in exports"]);
    // Neither request is dropped, and the second account's rows stay.
    expect(requests.list().map((request) => request.owner)).toEqual(["user_a", "user_b"]);
    expect(kept().snapshots).toEqual(["user_b"]);
    const website = await Bun.file(new URL("../src/account/website.ts", import.meta.url)).text();
    expect(website).toContain("{ ...cleanup, active: current }");
  });

  test("a value with an embedded NUL, which iOS reads only up to the NUL, is repaired in SQL", () => {
    const { db } = device();
    // Expo SQLite on iOS reads text with String(cString:), which stops at a NUL.
    const truncating: Database = {
      ...db,
      getAllSync: (source, ...params) =>
        db
          .getAllSync(source, ...params)
          .map((row) =>
            Object.fromEntries(
              Object.entries(row as Record<string, unknown>).map(([name, value]) => [
                name,
                typeof value === "string" ? value.split("\0")[0] : value,
              ]),
            ),
          ),
    };
    const id = "00000000-0000-4000-8000-0000000000aa";
    db.runSync(
      "INSERT INTO device (key, value) VALUES ('account-cleanup:user_a', ? || char(0) || 'x')",
      `sign-out:${id}`,
    );
    db.runSync("INSERT INTO device (key, value) VALUES ('account-cleanup:user_b', 'junk' || char(0) || 'x')");
    const requests = tableCleanupRequests(() => truncating);
    const first = requests.list();
    expect(first.map((request) => request.signOut)).toEqual([true, true]);
    // The repair took: each read lists the same new IDs.
    expect(requests.list()).toEqual(first);
    expect(first[0]?.id).not.toBe(id);
    beforeSignIn(requests);
    expect(requests.list().every((request) => !request.signOut)).toBe(true);
  });

  test("an account with no request opens without writing, even when storage refuses writes", async () => {
    const { db } = device();
    const requests = faulty(tableCleanupRequests(() => db));
    requests.faults.add("remove");
    requests.faults.add("signedOut");
    expect(noCleanupRequest("user_a", requests)).toBe(true);
    expect(await keepAccountData("user_a", requests, cleanupOf(db).cleanup)).toBe(true);
  });

  test("photo picker copies that can't be deleted keep the request for a retry", async () => {
    const { db } = device();
    const { session } = await signedIn("user_a");
    const requests = tableCleanupRequests(() => db);
    const { cleanup } = cleanupOf(db);
    const failing: DeviceCleanup = {
      ...cleanup,
      clearPickerCopies: () => {
        throw new Error("The folder could not be deleted.");
      },
    };
    expect(await signOutAndForget(session, "user_a", failing, requests)).toBe(false);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: false }]);
    expect(await finishDeviceCleanup(requests, cleanup, () => true)).toBe(true);
    expect(requests.list()).toEqual([]);
    const source = await Bun.file(new URL("../src/account/device-cleanup.ts", import.meta.url)).text();
    expect(source).toContain("clearPickerCopies: deletePickerCopies,");
  });

  test("a request left asking to sign out holds the next sign-in until it can be marked", async () => {
    const { db } = device();
    const { secrets, values } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const requests = faulty(tableCleanupRequests(() => db));
    const session = new Session(
      oauth,
      secrets,
      () => 1_000_000,
      tableSignOutRecord(() => db),
    );
    await session.restore();
    // The deletion fails and so does recording that the sign-out finished.
    requests.faults.add("signedOut");
    await signOutAndForget(session, "user_a", cleanupOf(db, "failed").cleanup, requests);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: true }]);
    expect(() => beforeSignIn(requests)).toThrow("Sign-in didn't finish. Try again.");

    requests.faults.delete("signedOut");
    beforeSignIn(requests);
    await session.signIn();
    await session.setOwner("user_b", session.generation());
    // The next launch deletes user_a's data and opens user_b's sign-in.
    const { session: relaunched } = await relaunch(db, secrets);
    expect(relaunched.getState()).toEqual({ status: "signedIn", owner: "user_b" });
    expect(values.get(keys.refresh)).toBe("refresh-new");
  });

  test("signing back in after a failed deletion deletes the old queue first, so its changes are never sent", async () => {
    const { db, kept } = device();
    const requests = faulty(tableCleanupRequests(() => db));
    const { session } = await signedIn("user_a");
    // Signing out can't delete the account's rows.
    const { cleanup } = cleanupOf(db);
    const refusing: DeviceCleanup = {
      ...cleanup,
      forget: () => {
        throw new Error("The database is busy.");
      },
    };
    expect(await signOutAndForget(session, "user_a", refusing, requests)).toBe(false);
    expect(kept().pending).toEqual(["user_a", "user_b"]);
    const [left] = tableStorage(() => db).readPending("user_a");
    if (!left) throw new Error("The old change should still be queued.");

    // The same account signs in again; while the deletion still fails, the account stays closed.
    expect(noCleanupRequest("user_a", requests)).toBe(false);
    expect(await keepAccountData("user_a", requests, refusing)).toBe(false);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: false }]);
    // A request still ending a sign-out keeps it closed too.
    const other = tableCleanupRequests(() => db);
    const signingOut = other.add("user_c");
    expect(await keepAccountData("user_c", other, cleanup)).toBe(false);
    other.remove(signingOut);

    // Once it succeeds, the request goes and the account's sync starts with no old change.
    expect(await keepAccountData("user_a", requests, cleanup)).toBe(true);
    expect(requests.list()).toEqual([]);
    expect(kept().pending).toEqual(["user_b"]);
    const sent: Mutation[] = [];
    const engine = new SyncEngine({
      owner: "user_a",
      storage: tableStorage(() => db),
      transport: {
        load: async () => ({ owner: "user_a", records }),
        save: async (request) => {
          sent.push(request);
          return { status: "saved", record: null, first: true };
        },
      },
    });
    await engine.start();
    await engine.flush();
    expect(sent).toEqual([]);
    expect(sent.map((request) => request.operationId)).not.toContain(left.request.operationId);
    // The widget is left to the new sign-in.
    const { session: relaunched, steps } = await relaunch(
      db,
      keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" }).secrets,
    );
    expect(relaunched.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    expect(steps).toEqual([]);
  });

  test("a retry that finishes late never removes a newer request for the same account", () => {
    const { db } = device();
    const requests = tableCleanupRequests(() => db);
    requests.add("user_a");
    const [older] = requests.list();
    if (!older) throw new Error("The request should be saved.");
    requests.signedOut(older);
    // The account signs in and out again while the older retry runs.
    requests.add("user_a");
    requests.signedOut(older);
    requests.remove(older);
    expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: true }]);
    expect(requests.list()[0]?.id).not.toBe(older.id);
  });

  test("the app opens through the cleanup requests at launch and retries them in the foreground", async () => {
    const app = await Bun.file(new URL("../src/App.tsx", import.meta.url)).text();
    expect(app).not.toContain("session.restore()");
    expect(app).toContain("void openSavedAccount();");
    expect(app).toContain("void retryDeviceCleanup();");
    expect(app).toContain("<OpenAccount key={state.owner} owner={state.owner} />");
    expect(app).toContain('accountDataClear(owner) ? "open" : "checking"');
    expect(app).toContain("void keepOpenedAccount(owner).then(");
    // The storage error screen offers the same sign-out as the account error screen.
    const gate = app.slice(app.indexOf("function OpenAccount("), app.indexOf("function FindAccount()"));
    expect(gate).toContain(
      '<Button label="Sign out" tone="plain" onPress={() => void signOutFromAccountError(session)} />',
    );
    expect(gate).toContain("{accountErrorSignOutNote}");
    // Picker copies and exports are cleared at every launch.
    const launch = app.slice(app.indexOf("function Root()"), app.indexOf("void openSavedAccount();"));
    expect(launch).toContain("clearPickerCopies();");
    const screen = await Bun.file(new URL("../src/screens/SignInScreen.tsx", import.meta.url)).text();
    expect(screen).toContain("await signInToFitness();");
    expect(screen).not.toContain("session.signIn()");
  });
});

/**
 * An older build, installed over this one, signing in to `owner`: it saves
 * its own token and finishes this build's sign-out record.
 */
function olderBuildSignsIn(db: Database, values: Map<string, string>, owner: string) {
  values.set(keys.refresh, "older");
  values.set(keys.owner, owner);
  db.runSync("DELETE FROM device WHERE key = 'sign-out-unfinished'");
}

describe("an older build installed over this one", () => {
  for (const failure of ["widget", "rows"] as const)
    test(`after a sign-out that left the ${failure}, signing in there and returning ${failure === "widget" ? "keeps that build's data" : "deletes the discarded data before sync"}`, async () => {
      const { db } = device();
      const { secrets, values } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
      const requests = tableCleanupRequests(() => db);
      const session = new Session(
        oauth,
        secrets,
        () => 1_000_000,
        tableSignOutRecord(() => db),
      );
      await session.restore();
      const { cleanup } = cleanupOf(db, failure === "widget" ? "failed" : "cleared");
      const busy = () => {
        throw new Error("The database is busy.");
      };
      expect(
        await signOutAndForget(
          session,
          "user_a",
          failure === "rows" ? { ...cleanup, forget: busy } : cleanup,
          requests,
        ),
      ).toBe(false);
      expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: false, rows: failure === "rows" }]);

      // The older build signs in to the same account and saves a typed value.
      olderBuildSignsIn(db, values, "user_a");
      tableDrafts(() => db).set("user_a", "typed", "34");
      const { session: relaunched, steps } = await relaunch(db, secrets);
      expect(relaunched.getState()).toEqual({ status: "signedIn", owner: "user_a" });
      expect(values.get(keys.refresh)).toBe("older");
      expect(requests.list()).toEqual([]);
      if (failure === "widget") {
        // The rows went at sign-out, so only the rest is cleared again.
        expect(steps).toEqual(["picker copies", "exports", "images", "widget"]);
        expect(tableDrafts(() => db).get("user_a", "typed")).toBe("34");
      } else {
        // The discarded queue is still there, so the rows go before sync starts.
        expect(steps).toEqual(["forget user_a", "picker copies", "exports", "images", "widget"]);
        expect(tableStorage(() => db).readPending("user_a")).toEqual([]);
      }
    });

  for (const owner of ["user_a", "user_b"])
    test(`a sign-out left unfinished never ends the sign-in made there (${owner === "user_a" ? "same" : "another"} account)`, async () => {
      const { db, kept } = device();
      const { secrets, values, faults } = keychain({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
      const requests = tableCleanupRequests(() => db);
      const session = new Session(
        oauth,
        secrets,
        () => 1_000_000,
        tableSignOutRecord(() => db),
      );
      await session.restore();
      faults.remove = true;
      expect(await signOutAndForget(session, "user_a", cleanupOf(db).cleanup, requests)).toBe(true);
      expect(session.getState()).toEqual({ status: "signOutUnfinished" });
      expect(requests.list()).toMatchObject([{ owner: "user_a", signOut: true, rows: false }]);
      faults.remove = false;

      olderBuildSignsIn(db, values, owner);
      tableDrafts(() => db).set(owner, "typed", "34");
      const { session: relaunched, steps } = await relaunch(db, secrets);
      expect(relaunched.getState()).toEqual({ status: "signedIn", owner });
      expect(values.get(keys.refresh)).toBe("older");
      expect(tableDrafts(() => db).get(owner, "typed")).toBe("34");
      expect(requests.list()).toEqual([]);
      // The request deletes the rest of user_a's data; its rows are already gone.
      expect(steps).toEqual(["picker copies", "exports", "images", "widget"]);
      expect(kept().snapshots).toEqual(["user_b"]);
    });

  test("a sign-in of this build that iOS ends before its sync starts still has the data deleted first", async () => {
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
    const { cleanup } = cleanupOf(db);
    const busy = () => {
      throw new Error("The database is busy.");
    };
    expect(await signOutAndForget(session, "user_a", { ...cleanup, forget: busy }, requests)).toBe(false);

    // The account signs in again here, and iOS ends the app before the account opens.
    beforeSignIn(requests);
    await session.signIn();
    await session.setOwner("user_a", session.generation());
    const { session: relaunched, steps } = await relaunch(db, secrets);
    expect(steps).toEqual(["forget user_a", "picker copies", "exports", "images", "widget"]);
    expect(relaunched.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    expect(requests.list()).toEqual([]);
    expect(kept().snapshots).toEqual(["user_b"]);
  });

  test("a request whose key holds a NUL is removed by its stored key, and the others stay", () => {
    const { db } = device();
    const requests = tableCleanupRequests(() => db);
    const other = requests.add("user_b");
    const value = JSON.stringify({ id: crypto.randomUUID(), signOut: true, rows: true, tag: null, reopen: null });
    db.runSync("INSERT INTO device (key, value) VALUES (?, ?)", "account-cleanup:user_a\0x", value);
    const nul = "SELECT key FROM device WHERE instr(CAST(key AS BLOB), x'00') > 0";
    expect(db.getAllSync(nul)).toHaveLength(1);
    expect(requests.list()).toEqual([other]);
    expect(db.getAllSync(nul)).toEqual([]);
  });

  test("rows are recorded as deleted only with the deletion: when the record fails, the rows stay", async () => {
    const { db, kept } = device();
    const { session } = await signedIn("user_a");
    const requests = faulty(tableCleanupRequests(() => db));
    requests.faults.add("rowsDeleted");
    expect(await signOutAndForget(session, "user_a", cleanupOf(db).cleanup, requests)).toBe(false);
    expect(kept().snapshots).toEqual(["user_a", "user_b"]);
    expect(requests.list()).toMatchObject([{ owner: "user_a", rows: true }]);
  });

  test("a stored request with a repeated field is rewritten, so SQL and the app name the same ID", () => {
    const { db } = device();
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    db.runSync(
      "INSERT INTO device (key, value) VALUES ('account-cleanup:user_a', ?)",
      `{"id":"${first}","signOut":true,"rows":true,"token":null,"id":"${second}"}`,
    );
    const requests = tableCleanupRequests(() => db);
    const [request] = requests.list();
    if (!request) throw new Error("The request should be listed.");
    expect([first, second]).not.toContain(request.id);
    beforeSignIn(requests);
    expect(requests.list()).toEqual([{ ...request, signOut: false }]);
  });

  test("listing no requests writes nothing, so a database that refuses writes still opens", () => {
    const { db } = device();
    db.execSync("PRAGMA query_only = ON");
    expect(tableCleanupRequests(() => db).list()).toEqual([]);
  });
});
