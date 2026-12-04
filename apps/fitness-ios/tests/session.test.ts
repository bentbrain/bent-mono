import { describe, expect, test } from "bun:test";
import { runDeletionHandoff } from "../src/account/deletion-handoff";
import type { DeletionHandoff } from "../src/account/deletion-handoff";
import { RefreshRejected, Session, SessionExpired, memorySignOutRecord } from "../src/account/session";
import { forgetDeviceAccount } from "../src/account/sign-out";
import { WidgetPublisher } from "../src/logic/widget";
import type { OAuthClient, SecretStore, SignOutRecord, Tokens } from "../src/account/session";

function memorySecrets(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store: SecretStore = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    remove: async (key) => void values.delete(key),
  };
  return { store, values };
}

function fakeOAuth() {
  const calls = { authorize: 0, refresh: [] as string[], revoke: [] as string[] };
  let n = 0;
  const next = (refresh = true): Tokens => ({
    accessToken: `access-${++n}`,
    refreshToken: refresh ? `refresh-${n}` : null,
    expiresAt: 1_000_000 + 3_600_000,
  });
  const behaviour = { refresh: "ok" as "ok" | "rejected" | "offline", withRefresh: true };
  const oauth: OAuthClient = {
    async authorize() {
      calls.authorize++;
      return next(behaviour.withRefresh);
    },
    async refresh(token) {
      calls.refresh.push(token);
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (behaviour.refresh === "rejected") throw new RefreshRejected("invalid_grant");
      if (behaviour.refresh === "offline") throw new TypeError("Network request failed");
      return next();
    },
    async revoke(token) {
      calls.revoke.push(token);
    },
  };
  return { oauth, calls, behaviour };
}

const keys = { refresh: "fitness.account.refresh.v1", owner: "fitness.account.owner.v1" };

describe("account session", () => {
  test("Watch speech keeps its scope after a restart and revokes it on account change or sign-out", async () => {
    const { oauth } = fakeOAuth();
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const first = new Session(oauth, secrets.store);
    await first.restore();
    const voice = first.watchVoiceScope();
    expect(voice).toBeTruthy();

    const reopened = new Session(oauth, secrets.store);
    await reopened.restore();
    expect(reopened.watchVoiceScope()).toBe(voice);
    await reopened.setOwner("user_b", reopened.generation());
    const changed = reopened.watchVoiceScope();
    expect(changed).toBeTruthy();
    expect(changed).not.toBe(voice);
    await reopened.signOut();
    expect(reopened.watchVoiceScope()).toBeNull();
    await settledRevocations();
    expect(secrets.values.size).toBe(0);
    await reopened.signIn();
    expect(reopened.watchVoiceScope()).not.toBe(changed);
  });

  test("restores a saved sign-in and refreshes once for concurrent callers", async () => {
    const { oauth, calls } = fakeOAuth();
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store, () => 1_000_000);
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    const [a, b] = await Promise.all([session.token(), session.token()]);
    expect(a).toBe("access-1");
    expect(b).toBe("access-1");
    expect(calls.refresh).toEqual(["saved"]);
    // The rotated refresh token replaces the saved one.
    expect(secrets.values.get(keys.refresh)).toBe("refresh-1");
    // A valid token is reused; `fresh` issues a new one.
    expect(await session.token()).toBe("access-1");
    expect(await session.token({ fresh: true })).toBe("access-2");
  });

  test("refreshes shortly before expiry and after Fitness refuses a token", async () => {
    const { oauth } = fakeOAuth();
    let now = 1_000_000;
    const session = new Session(oauth, memorySecrets({ [keys.refresh]: "saved" }).store, () => now);
    await session.restore();
    expect(await session.token()).toBe("access-1");
    now = 1_000_000 + 3_600_000 - 30_000;
    expect(await session.token()).toBe("access-2");
    session.invalidate("access-2");
    expect(await session.token()).toBe("access-3");
  });

  test("signing in keeps the refresh token and needs one", async () => {
    const { oauth, behaviour } = fakeOAuth();
    const secrets = memorySecrets({ [keys.owner]: "user_old" });
    const session = new Session(oauth, secrets.store, () => 1_000_000);
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedOut" });
    await session.signIn();
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    expect(secrets.values.get(keys.refresh)).toBe("refresh-1");
    expect(secrets.values.has(keys.owner)).toBe(false);
    // An owner reported for an earlier sign-in is ignored.
    await session.setOwner("user_stale", session.generation() - 1);
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    await session.setOwner("user_new", session.generation());
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_new" });

    behaviour.withRefresh = false;
    const other = new Session(oauth, memorySecrets().store);
    await expect(other.signIn()).rejects.toThrow("refresh token");
    expect(other.getState().status).toBe("loading");
  });

  test("a refused refresh ends the session; an unreachable Clerk keeps it", async () => {
    const { oauth, behaviour } = fakeOAuth();
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store, () => 1_000_000);
    await session.restore();

    behaviour.refresh = "offline";
    await expect(session.token()).rejects.toThrow("Network request failed");
    expect(session.getState().status).toBe("signedIn");

    behaviour.refresh = "rejected";
    await expect(session.token()).rejects.toBeInstanceOf(SessionExpired);
    expect(session.getState()).toMatchObject({ status: "signedOut" });
    await settledRevocations();
    expect(secrets.values.size).toBe(0);
    await expect(session.token()).rejects.toBeInstanceOf(SessionExpired);
  });

  test("signing out revokes the refresh token and forgets the account", async () => {
    const { oauth, calls } = fakeOAuth();
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store);
    await session.restore();
    await session.signOut();
    expect(calls.revoke).toEqual(["saved"]);
    await settledRevocations();
    expect(secrets.values.size).toBe(0);
    expect(session.getState()).toEqual({ status: "signedOut" });
  });

  test("a refresh that finishes after sign-out cannot sign the account back in", async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const revoked: string[] = [];
    let entered = () => undefined as void;
    const refreshing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "a", refreshToken: "r", expiresAt: null }),
      refresh: async () => {
        entered();
        await gate;
        return { accessToken: "late-access", refreshToken: "late-refresh", expiresAt: null };
      },
      revoke: async (token) => void revoked.push(token),
    };
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store);
    await session.restore();
    const pending = session.token();
    // Sign out while Clerk is answering the refresh.
    await refreshing;
    await session.signOut();
    release();
    await expect(pending).rejects.toBeInstanceOf(SessionExpired);
    await settledRevocations();
    expect(secrets.values.size).toBe(0);
    expect(revoked.sort()).toEqual(["late-refresh", "saved"]);
    const restored = new Session(oauth, secrets.store);
    await restored.restore();
    expect(restored.getState()).toEqual({ status: "signedOut" });
    // A token for a past sign-in is refused.
    await expect(session.token({ generation: session.generation() - 1 })).rejects.toBeInstanceOf(SessionExpired);
  });

  test("signing out refuses tokens at once, while revocation is still running", async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let refreshes = 0;
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "a", refreshToken: "r", expiresAt: null }),
      refresh: async () => {
        refreshes++;
        return { accessToken: "late", refreshToken: "late-refresh", expiresAt: null };
      },
      revoke: async () => {
        await gate;
      },
    };
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store);
    await session.restore();
    const signingOut = session.signOut();
    expect(session.getState()).toEqual({ status: "signingOut" });
    await expect(session.token()).rejects.toBeInstanceOf(SessionExpired);
    release();
    await signingOut;
    expect(refreshes).toBe(0);
    await settledRevocations();
    expect(secrets.values.size).toBe(0);
  });

  test("a refresh held at its Keychain write cannot touch a later sign-in's token", async () => {
    let releaseWrite = () => undefined as void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let n = 0;
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "b-access", refreshToken: "b-refresh", expiresAt: null }),
      refresh: async () => ({ accessToken: `a-access-${++n}`, refreshToken: `a-refresh-${n}`, expiresAt: null }),
      revoke: async () => undefined,
    };
    const memory = memorySecrets({ [keys.refresh]: "a-saved", [keys.owner]: "user_a" });
    let holdNextWrite = true;
    const secrets: SecretStore = {
      ...memory.store,
      set: async (key, value) => {
        if (holdNextWrite && value.startsWith("a-refresh")) {
          holdNextWrite = false;
          await writeGate;
        }
        return memory.store.set(key, value);
      },
    };
    const session = new Session(oauth, secrets);
    await session.restore();
    const refreshing = session.token({ fresh: true });
    // Let the refresh reach its write, then sign out and sign in as B.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const switching = (async () => {
      await session.signOut();
      await session.signIn();
    })();
    releaseWrite();
    await expect(refreshing).rejects.toBeInstanceOf(SessionExpired);
    await switching;
    expect(memory.values.get(keys.refresh)).toBe("b-refresh");
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
  });

  test("sign-out clears the Keychain before Clerk answers the revocation", async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "b-access", refreshToken: "b-refresh", expiresAt: null }),
      refresh: async () => ({ accessToken: "x", refreshToken: null, expiresAt: null }),
      revoke: async () => {
        await gate;
      },
    };
    const secrets = memorySecrets({ [keys.refresh]: "a-saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store);
    await session.restore();
    // Revocation is still waiting for Clerk when sign-out returns, so only
    // the copy kept to revoke is left.
    await session.signOut();
    expect([...secrets.values.keys()]).toEqual([revokeKeys.list]);
    const relaunched = new Session(oauth, secrets.store);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    // A new sign-in doesn't wait for the old revocation.
    await session.signIn();
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    expect(secrets.values.get(keys.refresh)).toBe("b-refresh");
    release();
  });

  test("a sign-out during a sign-in's Keychain write leaves the app signed out", async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = () => undefined as void;
    const writing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "access", refreshToken: "refresh", expiresAt: null }),
      refresh: async () => ({ accessToken: "x", refreshToken: null, expiresAt: null }),
      revoke: async () => undefined,
    };
    const memory = memorySecrets();
    const secrets: SecretStore = {
      ...memory.store,
      set: async (key, value) => {
        entered();
        await gate;
        return memory.store.set(key, value);
      },
    };
    const session = new Session(oauth, secrets);
    await session.restore();
    const signingIn = session.signIn();
    await writing;
    const signingOut = session.signOut();
    release();
    await expect(signingIn).rejects.toBeInstanceOf(SessionExpired);
    await signingOut;
    expect(session.getState()).toEqual({ status: "signedOut" });
    expect(memory.values.size).toBe(0);
  });

  test("a late refresh's revocation does not hold up the next sign-in", async () => {
    let releaseRevoke = () => undefined as void;
    const revokeGate = new Promise<void>((resolve) => {
      releaseRevoke = resolve;
    });
    let releaseRefresh = () => undefined as void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let entered = () => undefined as void;
    const refreshing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "b-access", refreshToken: "b-refresh", expiresAt: null }),
      refresh: async () => {
        entered();
        await refreshGate;
        return { accessToken: "a-late", refreshToken: "a-rotated", expiresAt: null };
      },
      revoke: async () => {
        await revokeGate;
      },
    };
    const secrets = memorySecrets({ [keys.refresh]: "a-saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store);
    await session.restore();
    const late = session.token({ fresh: true });
    await refreshing;
    await session.signOut();
    releaseRefresh();
    await expect(late).rejects.toBeInstanceOf(SessionExpired);
    // Both revocations are still waiting for Clerk; signing in does not wait.
    await session.signIn();
    expect(secrets.values.get(keys.refresh)).toBe("b-refresh");
    releaseRevoke();
  });

  test("sign-out shows the sign-in screen after cleanup, and says when cleanup failed", async () => {
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "a", refreshToken: "r", expiresAt: null }),
      refresh: async () => ({ accessToken: "a", refreshToken: null, expiresAt: null }),
      revoke: async () => undefined,
    };
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const session = new Session(oauth, secrets.store);
    await session.restore();
    const seen: string[] = [];
    await session.signOut(async () => {
      seen.push(session.getState().status);
      expect(secrets.values.size).toBe(0);
      throw new Error("disk");
    });
    expect(seen).toEqual(["signingOut"]);
    expect(session.getState()).toMatchObject({
      status: "signedOut",
      message: expect.stringContaining("could not be removed"),
    });
  });
});

/** A Keychain whose deletions fail while `failing` is true, as when iOS refuses the change. */
function keychainRefusingDeletes(initial: Record<string, string>) {
  const memory = memorySecrets(initial);
  const control = { failing: true, attempts: 0 };
  const store: SecretStore = {
    ...memory.store,
    remove: async (key) => {
      control.attempts++;
      if (control.failing) throw new Error("The Keychain could not delete the item.");
      return memory.store.remove(key);
    },
  };
  return { store, values: memory.values, control };
}

/** Clerk while this iPhone is offline: refreshes and revocations fail until `online`. */
function offlineClerk() {
  const revoked: string[] = [];
  const refreshed: string[] = [];
  const control = { online: false, revoked, refreshed };
  const oauth: OAuthClient = {
    authorize: async () => ({ accessToken: "new-access", refreshToken: "new-refresh", expiresAt: null }),
    refresh: async (token) => {
      control.refreshed.push(token);
      if (!control.online) throw new TypeError("Network request failed");
      return { accessToken: "access", refreshToken: null, expiresAt: null };
    },
    revoke: async (token) => {
      if (!control.online) throw new TypeError("Network request failed");
      control.revoked.push(token);
    },
  };
  return { oauth, control };
}

const settledRevocations = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("signing out when the Keychain can't delete the sign-in", () => {
  test("offline, sign-out says it didn't finish and keeps the account closed", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    let cleaned = false;
    await session.signOut(async () => {
      cleaned = true;
    });
    // The account's data on this iPhone is still deleted.
    expect(cleaned).toBe(true);
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    // The token is overwritten, so an older build, which doesn't read the
    // record, can't use it either; it's kept apart to revoke later.
    expect(keychain.values.get(keys.refresh)).toBe("");
    expect(keychain.values.get("fitness.account.revoke.v1")).toBe(JSON.stringify(["saved"]));
    expect(await record.pending()).toBe(true);
    await expect(session.token()).rejects.toBeInstanceOf(SessionExpired);
    await settledRevocations();
    expect(control.revoked).toEqual([]);
    expect(control.refreshed).toEqual([]);
  });

  test("a relaunch deletes the saved sign-in instead of opening it, and keeps trying", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    await new Session(oauth, keychain.store, Date.now, record).signOut();

    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    await expect(relaunched.token()).rejects.toBeInstanceOf(SessionExpired);
    expect(control.refreshed).toEqual([]);
    // Coming back to the foreground tries again; the Keychain still refuses.
    const attempts = keychain.control.attempts;
    expect(await relaunched.finishSignOut()).toBe(false);
    expect(keychain.control.attempts).toBe(attempts + 1);
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    expect(keychain.values.get(keys.refresh)).toBe("");
  });

  test("a later retry deletes the sign-in, revokes it and shows the sign-in screen", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut(async () => {
      throw new Error("disk");
    });
    expect(session.getState()).toEqual({
      status: "signOutUnfinished",
      message: expect.stringContaining("could not be removed"),
    });

    control.online = true;
    keychain.control.failing = false;
    expect(await session.finishSignOut()).toBe(true);
    // What cleanup left is shown once signing out has finished.
    expect(session.getState()).toEqual({
      status: "signedOut",
      message: expect.stringContaining("could not be removed"),
    });
    // The copy kept to revoke goes once Clerk confirms.
    await settledRevocations();
    expect(keychain.values.size).toBe(0);
    expect(await record.pending()).toBe(false);
    await settledRevocations();
    expect(control.revoked).toEqual(["saved"]);

    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
  });

  test("while the sign-out is unfinished, the Watch gets no speech scope", async () => {
    const { oauth } = offlineClerk();
    const voiceKey = "fitness.account.watch-voice.v1";
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a", [voiceKey]: "voice" });
    const record = memorySignOutRecord();
    await new Session(oauth, keychain.store, Date.now, record).signOut();

    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    expect(relaunched.watchVoiceScope()).toBeNull();
    keychain.control.failing = false;
    expect(await relaunched.finishSignOut()).toBe(true);
    expect(keychain.values.has(voiceKey)).toBe(false);
  });

  test("a sign-in the Keychain can't keep is revoked", async () => {
    const { oauth, control } = offlineClerk();
    control.online = true;
    const memory = memorySecrets();
    const store: SecretStore = {
      ...memory.store,
      set: async () => {
        throw new Error("The Keychain could not add the item.");
      },
    };
    const session = new Session(oauth, store, Date.now, memorySignOutRecord());
    await expect(session.signIn()).rejects.toThrow("could not add");
    expect(session.getState().status).not.toBe("signedIn");
    await settledRevocations();
    expect(control.revoked).toEqual(["new-refresh"]);
  });

  test("a relaunch that can delete the sign-in shows the sign-in screen", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    await new Session(oauth, keychain.store, Date.now, record).signOut();
    control.online = true;
    keychain.control.failing = false;
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    // The copy kept to revoke goes once Clerk confirms.
    await settledRevocations();
    expect(keychain.values.size).toBe(0);
    await settledRevocations();
    expect(control.revoked).toEqual(["saved"]);
  });

  test("the account stays closed in this run when the record can't be written either", async () => {
    const { oauth } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record: SignOutRecord = {
      pending: () => false,
      set: () => {
        throw new Error("disk full");
      },
      clear: () => undefined,
    };
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(await session.finishSignOut()).toBe(false);
    keychain.control.failing = false;
    expect(await session.finishSignOut()).toBe(true);
    expect(session.getState()).toEqual({ status: "signedOut" });
    // Clerk can't be reached, so only the copy kept to revoke stays.
    expect([...keychain.values.keys()]).toEqual(["fitness.account.revoke.v1"]);
  });

  test("a relaunch stays closed when neither the record nor the deletion can be written", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record: SignOutRecord = {
      pending: () => false,
      set: () => {
        throw new Error("disk full");
      },
      clear: () => undefined,
    };
    await new Session(oauth, keychain.store, Date.now, record).signOut();
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState().status).not.toBe("signedIn");
    expect(control.refreshed).toEqual([]);
    keychain.control.failing = false;
    expect(await relaunched.finishSignOut()).toBe(true);
    // Clerk can't be reached, so only the copy kept to revoke stays.
    expect([...keychain.values.keys()]).toEqual(["fitness.account.revoke.v1"]);
  });

  test("a record that can be read on a second try opens the account", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    let reads = 0;
    const record: SignOutRecord = {
      pending: () => {
        if (++reads < 2) throw new Error("database busy");
        return false;
      },
      set: () => undefined,
      clear: () => undefined,
    };
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    await settledRevocations();
    expect(control.revoked).toEqual([]);
  });

  test("a sign-in that fails after replacing a left-over token revokes both", async () => {
    const { oauth, control } = offlineClerk();
    control.online = true;
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(session.getState().status).toBe("signOutUnfinished");
    // The Keychain still refuses deletions, so removing the owner fails.
    await expect(session.signIn()).rejects.toThrow();
    await settledRevocations();
    // Asking Clerk again for the same token is harmless.
    expect(new Set(control.revoked)).toEqual(new Set(["saved", "new-refresh"]));
    expect(session.getState().status).not.toBe("signedIn");
  });

  test("a retry queued while signing in keeps the new sign-in", async () => {
    const { oauth, control } = offlineClerk();
    control.online = true;
    const memory = memorySecrets();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const store: SecretStore = {
      ...memory.store,
      set: async (key, value) => {
        if (key === keys.refresh) await held;
        return memory.store.set(key, value);
      },
    };
    let failReads = false;
    const record: SignOutRecord = {
      pending: () => {
        if (failReads) throw new Error("database unavailable");
        return false;
      },
      set: () => undefined,
      clear: () => undefined,
    };
    const session = new Session(oauth, store, Date.now, record);
    await session.restore();
    const signingIn = session.signIn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The app comes to the foreground while the sign-in is being saved.
    const retry = session.finishSignOut();
    failReads = true;
    release();
    await signingIn;
    expect(await retry).toBe(true);
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    expect(memory.values.get(keys.refresh)).toBe("new-refresh");
    await settledRevocations();
    expect(control.revoked).toEqual([]);
  });

  test("a record that can't be read keeps the saved sign-in closed without deleting it", async () => {
    const { oauth, control } = offlineClerk();
    control.online = true;
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    let readable = false;
    const record: SignOutRecord = {
      pending: () => {
        if (!readable) throw new Error("database unavailable");
        return false;
      },
      set: () => undefined,
      clear: () => undefined,
    };
    const session = new Session(oauth, secrets.store, Date.now, record);
    await session.restore();
    expect(session.getState()).toEqual({ status: "loading" });
    await expect(session.token()).rejects.toBeInstanceOf(SessionExpired);
    expect(secrets.values.get(keys.refresh)).toBe("saved");
    // Once the record can be read, the app's next try opens the account.
    readable = true;
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    await settledRevocations();
    expect(control.revoked).toEqual([]);
    expect(control.refreshed).toEqual([]);
  });

  test("a saved sign-in the Keychain can't read yet is neither opened nor deleted", async () => {
    const { oauth, control } = offlineClerk();
    control.online = true;
    const memory = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const broken = { keychain: true, record: false };
    const store: SecretStore = {
      ...memory.store,
      get: async (key) => {
        if (broken.keychain) throw new Error("The Keychain is locked.");
        return memory.store.get(key);
      },
    };
    const record: SignOutRecord = {
      pending: () => {
        if (broken.record) throw new Error("database unavailable");
        return false;
      },
      set: () => undefined,
      clear: () => undefined,
    };
    const session = new Session(oauth, store, Date.now, record);
    await session.restore();
    expect(session.getState()).toEqual({ status: "loading" });
    // A foreground retry while the database can't be read deletes nothing.
    broken.keychain = false;
    broken.record = true;
    await session.finishSignOut();
    expect(memory.values.get(keys.refresh)).toBe("saved");
    broken.record = false;
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    await settledRevocations();
    expect(control.revoked).toEqual([]);
  });

  test("an older build reads the overwritten sign-in as signed out, offline too", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    await new Session(oauth, keychain.store, Date.now, memorySignOutRecord()).signOut();
    // Older builds open the account for any nonempty refresh token, before contacting Clerk.
    const olderBuildOpens = (token: string | undefined) => Boolean(token);
    expect(olderBuildOpens(keychain.values.get(keys.refresh))).toBe(false);
    expect(control.refreshed).toEqual([]);
  });

  test("a Keychain that won't keep an empty value gets a token Clerk refuses", async () => {
    const { oauth } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved" });
    const store: SecretStore = {
      ...keychain.store,
      set: async (key, value) => {
        if (value === "") throw new Error("The Keychain refused an empty item.");
        return keychain.store.set(key, value);
      },
    };
    const record = memorySignOutRecord();
    await new Session(oauth, store, Date.now, record).signOut();
    expect(keychain.values.get(keys.refresh)).toBe("fitness.signed-out");
    const relaunched = new Session(oauth, store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
  });

  test("a retry stopped before Clerk confirmed still revokes the kept token at the next launch", async () => {
    const { oauth, control } = offlineClerk();
    // The overwritten token was deleted, and the app stopped before Clerk answered.
    const secrets = memorySecrets({ "fitness.account.revoke.v1": JSON.stringify(["saved"]) });
    const record = memorySignOutRecord();
    await record.set();
    control.online = true;
    const relaunched = new Session(oauth, secrets.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    await settledRevocations();
    expect(control.revoked).toEqual(["saved"]);
    expect(secrets.values.size).toBe(0);
  });

  test("a second unfinished sign-out keeps the first token to revoke as well", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "token-a" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    // The Keychain deletes again and the sign-in for another account is saved, while Clerk is unreachable.
    keychain.control.failing = false;
    await session.signIn();
    keychain.control.failing = true;
    await session.signOut();
    expect(JSON.parse(keychain.values.get("fitness.account.revoke.v1") ?? "[]")).toEqual(["token-a", "new-refresh"]);
    control.online = true;
    keychain.control.failing = false;
    expect(await session.finishSignOut()).toBe(true);
    await settledRevocations();
    expect(new Set(control.revoked)).toEqual(new Set(["token-a", "new-refresh"]));
    expect(keychain.values.has("fitness.account.revoke.v1")).toBe(false);
  });

  test("a kept list that can't be read is left as it is", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({
      [keys.refresh]: "token-b",
      "fitness.account.revoke.v1": JSON.stringify(["token-a"]),
    });
    const store: SecretStore = {
      ...keychain.store,
      get: async (key) => {
        if (key === "fitness.account.revoke.v1") throw new Error("The Keychain is busy.");
        return keychain.store.get(key);
      },
    };
    const session = new Session(oauth, store, Date.now, memorySignOutRecord());
    await session.restore();
    await session.signOut();
    // The token for this sign-in is still overwritten, so no build can open it.
    expect(keychain.values.get(keys.refresh)).toBe("");
    expect(keychain.values.get("fitness.account.revoke.v1")).toBe(JSON.stringify(["token-a"]));
    control.online = true;
    await settledRevocations();
    expect(keychain.values.get("fitness.account.revoke.v1")).toBe(JSON.stringify(["token-a"]));
  });

  test("every token kept to revoke stays until Clerk revokes it", async () => {
    const { oauth, control } = offlineClerk();
    const many = Array.from({ length: 25 }, (_, i) => `token-${i}`);
    const keychain = keychainRefusingDeletes({
      [keys.refresh]: "token-last",
      "fitness.account.revoke.v1": JSON.stringify(many),
    });
    const session = new Session(oauth, keychain.store, Date.now, memorySignOutRecord());
    await session.restore();
    await session.signOut();
    expect(JSON.parse(keychain.values.get("fitness.account.revoke.v1") ?? "[]")).toEqual([...many, "token-last"]);
    control.online = true;
    keychain.control.failing = false;
    expect(await session.finishSignOut()).toBe(true);
    await settledRevocations();
    expect(new Set(control.revoked)).toEqual(new Set([...many, "token-last"]));
    expect(keychain.values.has("fitness.account.revoke.v1")).toBe(false);
  });

  test("an overwritten token found at launch is deleted even when the record can't be read", async () => {
    const { oauth } = offlineClerk();
    const memory = memorySecrets({ [keys.refresh]: "" });
    let reads = 0;
    const store: SecretStore = {
      ...memory.store,
      get: async (key) => {
        // The first Keychain read fails.
        if (key === keys.refresh && ++reads === 1) throw new Error("The Keychain is busy.");
        return memory.store.get(key);
      },
    };
    const record: SignOutRecord = {
      pending: () => {
        throw new Error("database unavailable");
      },
      set: () => undefined,
      clear: () => undefined,
    };
    const session = new Session(oauth, store, Date.now, record);
    // While the saved token can't be read, the app stays on its opening screen.
    await session.restore();
    expect(session.getState()).toEqual({ status: "loading" });
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedOut" });
    expect(memory.values.has(keys.refresh)).toBe(false);
  });

  test("with no saved sign-in, an unreadable record still shows the sign-in screen", async () => {
    const { oauth } = offlineClerk();
    const secrets = memorySecrets();
    const record: SignOutRecord = {
      pending: () => {
        throw new Error("database unavailable");
      },
      set: () => undefined,
      clear: () => undefined,
    };
    const session = new Session(oauth, secrets.store, Date.now, record);
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedOut" });
  });

  test("a retry queued behind an opening restore leaves the account open", async () => {
    const { oauth } = offlineClerk();
    const memory = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    let reads = 0;
    const store: SecretStore = {
      ...memory.store,
      get: async (key) => {
        // Reads fail from the second restore on.
        if (key === keys.refresh && ++reads > 2) throw new Error("The Keychain is locked.");
        return memory.store.get(key);
      },
    };
    const session = new Session(oauth, store, Date.now, memorySignOutRecord());
    const first = session.restore();
    const retry = session.restore();
    await Promise.all([first, retry]);
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_a" });
    await session.restore();
    expect(session.getState()).toEqual({ status: "signedIn", owner: "user_a" });
  });

  test("a token that can't be read, deleted or recorded is still overwritten", async () => {
    const { oauth, control } = offlineClerk();
    const memory = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const broken = { reads: false, deletes: true };
    const store: SecretStore = {
      get: async (key) => {
        if (broken.reads) throw new Error("The Keychain could not read the item.");
        return memory.store.get(key);
      },
      set: memory.store.set,
      remove: async (key) => {
        if (broken.deletes) throw new Error("The Keychain could not delete the item.");
        return memory.store.remove(key);
      },
    };
    const record: SignOutRecord = {
      pending: () => false,
      set: () => {
        throw new Error("disk full");
      },
      clear: () => undefined,
    };
    const session = new Session(oauth, store, Date.now, record);
    await session.restore();
    broken.reads = true;
    await session.signOut();
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(memory.values.get(keys.refresh)).not.toBe("saved");
    // Reads work again after a relaunch; the old sign-in doesn't open.
    broken.reads = false;
    const relaunched = new Session(oauth, store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState().status).not.toBe("signedIn");
    expect(control.refreshed).toEqual([]);
  });

  test("a sign-in that can't read or clear the record never saves its token", async () => {
    const { oauth, control } = offlineClerk();
    const memory = memorySecrets();
    const written: string[] = [];
    const secrets = {
      ...memory,
      store: {
        ...memory.store,
        set: async (key: string, value: string) => {
          written.push(value);
          return memory.store.set(key, value);
        },
      } satisfies SecretStore,
    };
    const broken = { record: true };
    const record: SignOutRecord = {
      pending: () => {
        if (broken.record) throw new Error("database unavailable");
        return false;
      },
      set: () => undefined,
      clear: () => {
        if (broken.record) throw new Error("database unavailable");
      },
    };
    const session = new Session(oauth, secrets.store, Date.now, record);
    await expect(session.signIn()).rejects.toThrow("Sign-in didn't finish");
    expect(session.getState().status).not.toBe("signedIn");
    // The token isn't written at all, so neither an exit nor a failed rollback can leave it.
    expect(written).not.toContain("new-refresh");
    expect(secrets.values.has(keys.refresh)).toBe(false);
    // Clerk can't be reached to revoke it, and the database recovers by the next launch.
    broken.record = false;
    const relaunched = new Session(oauth, secrets.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    expect(control.refreshed).toEqual([]);
  });

  test("signing in replaces the sign-in left behind and revokes it", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    control.online = true;
    keychain.control.failing = false;
    await session.signIn();
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    expect(keychain.values.get(keys.refresh)).toBe("new-refresh");
    expect(await record.pending()).toBe(false);
    await settledRevocations();
    expect(control.revoked).toEqual(["saved"]);
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedIn", owner: null });
  });

  test("a sign-in whose record can't be cleared is left closed too", async () => {
    const { oauth, control } = offlineClerk();
    control.online = true;
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved" });
    const memory = memorySignOutRecord();
    const record: SignOutRecord = {
      ...memory,
      clear: () => {
        throw new Error("disk");
      },
    };
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    keychain.control.failing = false;
    // Deleting works now, but clearing the record doesn't.
    await expect(session.signIn()).rejects.toThrow("Sign-in didn't finish");
    expect(session.getState().status).not.toBe("signedIn");
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    expect(keychain.values.has(keys.refresh)).toBe(false);
    await settledRevocations();
    // Each attempt asks Clerk again; repeating a revocation is harmless.
    expect(new Set(control.revoked)).toEqual(new Set(["new-refresh", "saved"]));
  });

  test("a refused refresh that can't delete the token never reopens on relaunch", async () => {
    const { oauth, behaviour } = fakeOAuth();
    const keychain = keychainRefusingDeletes({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, () => 1_000_000, record);
    await session.restore();
    behaviour.refresh = "rejected";
    await expect(session.token()).rejects.toBeInstanceOf(SessionExpired);
    // The app offers Try again at once, and keeps the message for afterwards.
    const ended = "Your Fitness sign-in ended. Sign in again to continue.";
    expect(session.getState()).toEqual({ status: "signOutUnfinished", message: ended });
    const relaunched = new Session(oauth, keychain.store, () => 1_000_000, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    keychain.control.failing = false;
    expect(await session.finishSignOut()).toBe(true);
    expect(session.getState()).toEqual({ status: "signedOut", message: ended });
  });

  test("normal sign-out leaves no record and the next launch is signed out", async () => {
    const { oauth, calls } = fakeOAuth();
    const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: "user_a" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, secrets.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(session.getState()).toEqual({ status: "signedOut" });
    await settledRevocations();
    expect(secrets.values.size).toBe(0);
    expect(await record.pending()).toBe(false);
    expect(calls.revoke).toEqual(["saved"]);
    expect(await session.finishSignOut()).toBe(true);
    expect(session.getState()).toEqual({ status: "signedOut" });
    const relaunched = new Session(oauth, secrets.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
  });
});

test("recovers the deleted account after the browser is dismissed and Clerk ends the sign-in", async () => {
  const owner = "user_deleted";
  const { oauth, behaviour } = fakeOAuth();
  const secrets = memorySecrets({ [keys.refresh]: "saved", [keys.owner]: owner });
  const session = new Session(oauth, secrets.store);
  await session.restore();
  const localCopies = new Set([owner, "user_other"]);
  const older = { owner: "user_other", state: "cd".repeat(24) };
  const handoffs = new Map([[older.owner, older]]);
  const store = {
    read: (id: string) => handoffs.get(id) ?? null,
    save: (handoff: DeletionHandoff) => void handoffs.set(handoff.owner, handoff),
    remove: (handoff: DeletionHandoff) => void handoffs.delete(handoff.owner),
  };
  let committedState = "";
  const state = "ab".repeat(24);
  await runDeletionHandoff(owner, {
    store,
    newState: () => state,
    async confirm(handoff) {
      expect(handoffs.get(owner)).toEqual(handoff);
      // The server committed. The phone lost the response and dismissed Safari.
      committedState = handoff.state;
      return false;
    },
    async clear() {
      throw new Error("Dismissal cannot erase local data.");
    },
  });
  behaviour.refresh = "rejected";
  await expect(session.token()).rejects.toBeInstanceOf(SessionExpired);
  expect(secrets.values.has(keys.owner)).toBe(false);
  const relaunched = new Session(oauth, secrets.store);
  await relaunched.restore();
  expect(relaunched.getState().status).toBe("signedOut");

  let widgetUnavailable = true;
  const widget = new WidgetPublisher({
    async save() {
      if (widgetUnavailable) throw new Error("Cannot replace the widget snapshot.");
    },
    async clear() {
      if (widgetUnavailable) throw new Error("Cannot remove the widget snapshot.");
    },
  });
  const resume = () =>
    runDeletionHandoff(owner, {
      store,
      newState: () => {
        throw new Error("Recovery must reuse the receipt.");
      },
      async confirm(handoff) {
        return handoff.owner === owner && handoff.state === committedState;
      },
      clear: (id) =>
        forgetDeviceAccount(id, {
          forget: (id) => {
            localCopies.delete(id);
          },
          clearPickerCopies: () => undefined,
          clearExports: () => undefined,
          clearImages: async () => undefined,
          clearWidget: () => widget.signOut(relaunched.generation()),
        }),
    });
  await expect(resume()).rejects.toThrow("The widget still shows account data.");
  expect(handoffs.get(owner)).toEqual({ owner, state });
  expect(handoffs.get(older.owner)).toEqual(older);
  widgetUnavailable = false;
  await resume();
  expect([...handoffs.values()]).toEqual([older]);
  expect(localCopies).toEqual(new Set(["user_other"]));
});

/** A Keychain whose reads, writes and deletes can fail key by key. */
function faultyKeychain(initial: Record<string, string>) {
  const memory = memorySecrets(initial);
  const faults = { read: new Set<string>(), write: new Set<string>(), remove: true };
  const store: SecretStore = {
    get: async (key) => {
      if (faults.read.has(key)) throw new Error("The Keychain is busy.");
      return memory.store.get(key);
    },
    set: async (key, value) => {
      if (faults.write.has(key)) throw new Error("The Keychain could not save the item.");
      return memory.store.set(key, value);
    },
    remove: async (key) => {
      if (faults.remove) throw new Error("The Keychain could not delete the item.");
      return memory.store.remove(key);
    },
  };
  const heal = () => {
    faults.read.clear();
    faults.write.clear();
    faults.remove = false;
  };
  return { store, values: memory.values, faults, heal };
}

const revokeKeys = { list: "fitness.account.revoke.v1", next: "fitness.account.revoke-next.v1" };

describe("keeping a token to revoke before it's overwritten", () => {
  test("a token the list can't take is kept on its own and revoked after a relaunch", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b", [revokeKeys.list]: JSON.stringify(["token-a"]) });
    keychain.faults.read.add(revokeKeys.list);
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(keychain.values.get(keys.refresh)).toBe("");
    expect(keychain.values.get(revokeKeys.next)).toBe("token-b");

    keychain.heal();
    control.online = true;
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    await settledRevocations();
    expect(new Set(control.revoked)).toEqual(new Set(["token-a", "token-b"]));
    expect(keychain.values.size).toBe(0);
  });

  test("a token that can't be kept anywhere stays until a later attempt keeps it", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b", [revokeKeys.next]: "token-a" });
    keychain.faults.read.add(revokeKeys.list);
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    // Overwriting the only copy now would leave Clerk nothing to revoke.
    expect(keychain.values.get(keys.refresh)).toBe("token-b");
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });

    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    expect(keychain.values.get(keys.refresh)).toBe("token-b");

    // The list can be read again, but the Keychain still refuses deletions.
    keychain.faults.read.clear();
    expect(await relaunched.finishSignOut()).toBe(false);
    expect(keychain.values.get(keys.refresh)).toBe("");
    expect(JSON.parse(keychain.values.get(revokeKeys.list) ?? "[]")).toEqual(["token-b", "token-a"]);

    keychain.heal();
    control.online = true;
    expect(await relaunched.finishSignOut()).toBe(true);
    await settledRevocations();
    expect(new Set(control.revoked)).toEqual(new Set(["token-a", "token-b"]));
    expect(keychain.values.size).toBe(0);
  });

  test("a token that can't be read stays while the record keeps the account closed", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    keychain.faults.read.add(keys.refresh);
    await session.signOut();
    expect(keychain.values.get(keys.refresh)).toBe("token-b");
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });

    keychain.faults.read.clear();
    expect(await session.finishSignOut()).toBe(false);
    expect(keychain.values.get(keys.refresh)).toBe("");
    keychain.heal();
    control.online = true;
    expect(await session.finishSignOut()).toBe(true);
    await settledRevocations();
    expect(control.revoked).toContain("token-b");
    expect(keychain.values.size).toBe(0);
  });

  test("without the record, a token that can't be kept is overwritten so a relaunch stays signed out", async () => {
    const { oauth } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b" });
    keychain.faults.read.add(revokeKeys.list);
    keychain.faults.write.add(revokeKeys.next);
    const record: SignOutRecord = {
      pending: () => false,
      set: () => {
        throw new Error("database unavailable");
      },
      clear: () => undefined,
    };
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(keychain.values.get(keys.refresh)).toBe("");
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState().status).not.toBe("signedIn");
  });

  test("an offline sign-out keeps the token until Clerk revokes it at a later launch", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b" });
    keychain.faults.remove = false;
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(session.getState()).toEqual({ status: "signedOut" });
    expect(keychain.values.has(keys.refresh)).toBe(false);
    expect(keychain.values.get(revokeKeys.list)).toBe(JSON.stringify(["token-b"]));

    control.online = true;
    await new Session(oauth, keychain.store, Date.now, record).restore();
    await settledRevocations();
    expect(control.revoked).toEqual(["token-b"]);
    expect(keychain.values.size).toBe(0);
  });

  test("a retry that deletes the token while Clerk is offline keeps it to revoke", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b", [revokeKeys.next]: "token-a" });
    keychain.faults.read.add(revokeKeys.list);
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(keychain.values.get(keys.refresh)).toBe("token-b");

    // The Keychain recovers before Clerk can be reached.
    keychain.heal();
    const retried = new Session(oauth, keychain.store, Date.now, record);
    await retried.restore();
    expect(retried.getState()).toEqual({ status: "signedOut" });
    expect(keychain.values.has(keys.refresh)).toBe(false);

    control.online = true;
    await new Session(oauth, keychain.store, Date.now, record).restore();
    await settledRevocations();
    expect(new Set(control.revoked)).toEqual(new Set(["token-a", "token-b"]));
    expect(keychain.values.size).toBe(0);
  });

  test("a record set earlier keeps a token that can't be kept in place when it can't be written again", async () => {
    const { oauth } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b", [revokeKeys.next]: "token-a" });
    keychain.faults.read.add(revokeKeys.list);
    const record: SignOutRecord = {
      pending: () => true,
      set: () => {
        throw new Error("database is read-only");
      },
      clear: () => undefined,
    };
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    expect(keychain.values.get(keys.refresh)).toBe("token-b");
  });

  test("a record confirmed at launch keeps the token when it can't be written or read again", async () => {
    const { oauth } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b", [revokeKeys.next]: "token-a" });
    keychain.faults.read.add(revokeKeys.list);
    keychain.faults.remove = false;
    let reads = 0;
    const record: SignOutRecord = {
      pending: () => {
        if (++reads > 1) throw new Error("database unavailable");
        return true;
      },
      set: () => {
        throw new Error("database unavailable");
      },
      clear: () => undefined,
    };
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
    expect(keychain.values.get(keys.refresh)).toBe("token-b");
  });

  test("a token kept to revoke never opens the account, even without the record", async () => {
    const { oauth, control } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b" });
    // Only the saved sign-in can't be changed, and SQLite can't be written.
    keychain.faults.write.add(keys.refresh);
    const record: SignOutRecord = {
      pending: () => false,
      set: () => {
        throw new Error("database unavailable");
      },
      clear: () => undefined,
    };
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(keychain.values.get(keys.refresh)).toBe("token-b");
    expect(keychain.values.get(revokeKeys.list)).toBe(JSON.stringify(["token-b"]));

    const offline = new Session(oauth, keychain.store, Date.now, record);
    await offline.restore();
    expect(offline.getState()).toEqual({ status: "signOutUnfinished" });

    // Clerk revokes it at the next launch, and the kept copy stays while the
    // Keychain still holds the token.
    control.online = true;
    const online = new Session(oauth, keychain.store, Date.now, record);
    await online.restore();
    expect(online.getState()).toEqual({ status: "signOutUnfinished" });
    await settledRevocations();
    expect(control.revoked).toContain("token-b");
    expect(keychain.values.get(revokeKeys.list)).toBe(JSON.stringify(["token-b"]));
    control.online = false;
    const later = new Session(oauth, keychain.store, Date.now, record);
    await later.restore();
    expect(later.getState()).toEqual({ status: "signOutUnfinished" });

    keychain.heal();
    control.online = true;
    expect(await later.finishSignOut()).toBe(true);
    await settledRevocations();
    expect(keychain.values.size).toBe(0);
  });

  test("a token already kept on its own needs no new write before it's deleted", async () => {
    const { oauth } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b", [revokeKeys.next]: "token-b" });
    keychain.faults.write.add(revokeKeys.list);
    keychain.faults.write.add(revokeKeys.next);
    keychain.faults.remove = false;
    const record = memorySignOutRecord();
    await record.set();
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signedOut" });
    expect(keychain.values.has(keys.refresh)).toBe(false);
    expect(keychain.values.get(revokeKeys.next)).toBe("token-b");
  });

  test("a token a refresh returns after sign-out is kept to revoke at a later launch", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const refreshing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const online = { value: false };
    const revoked: string[] = [];
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "a", refreshToken: "r", expiresAt: null }),
      refresh: async () => {
        entered();
        await gate;
        return { accessToken: "late-access", refreshToken: "late-refresh", expiresAt: null };
      },
      revoke: async (token) => {
        if (!online.value) throw new TypeError("Network request failed");
        revoked.push(token);
      },
    };
    const secrets = memorySecrets({ [keys.refresh]: "saved" });
    const session = new Session(oauth, secrets.store);
    await session.restore();
    const pending = session.token();
    await refreshing;
    await session.signOut();
    release();
    await expect(pending).rejects.toBeInstanceOf(SessionExpired);
    await settledRevocations();
    expect(new Set(JSON.parse(secrets.values.get(revokeKeys.list) ?? "[]"))).toEqual(
      new Set(["saved", "late-refresh"]),
    );
    online.value = true;
    await new Session(oauth, secrets.store).restore();
    await settledRevocations();
    expect(new Set(revoked)).toEqual(new Set(["saved", "late-refresh"]));
    expect(secrets.values.size).toBe(0);
  });

  test("a saved token stays closed while the tokens kept to revoke can't be read", async () => {
    const { oauth } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b", [revokeKeys.list]: JSON.stringify(["token-b"]) });
    keychain.faults.read.add(revokeKeys.list);
    const session = new Session(oauth, keychain.store, Date.now, memorySignOutRecord());
    await session.restore();
    expect(session.getState()).toEqual({ status: "loading" });
    keychain.faults.read.clear();
    await session.restore();
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
  });

  test("Try again writes the record once SQLite can, so a relaunch stays signed out", async () => {
    const { oauth } = offlineClerk();
    const keychain = faultyKeychain({ [keys.refresh]: "token-b" });
    keychain.faults.write.add(keys.refresh);
    keychain.faults.write.add(revokeKeys.list);
    keychain.faults.write.add(revokeKeys.next);
    const memory = memorySignOutRecord();
    const sqlite = { failing: true };
    const record: SignOutRecord = {
      pending: () => memory.pending(),
      set: () => {
        if (sqlite.failing) throw new Error("database unavailable");
        return memory.set();
      },
      clear: () => memory.clear(),
    };
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    await session.signOut();
    expect(session.getState()).toEqual({ status: "signOutUnfinished" });
    expect(await memory.pending()).toBe(false);

    sqlite.failing = false;
    expect(await session.finishSignOut()).toBe(false);
    expect(await memory.pending()).toBe(true);
    const relaunched = new Session(oauth, keychain.store, Date.now, record);
    await relaunched.restore();
    expect(relaunched.getState()).toEqual({ status: "signOutUnfinished" });
  });

  test("a token nothing could keep is revoked at the next retry", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const refreshing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const online = { value: false };
    const revoked: string[] = [];
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "a", refreshToken: "r", expiresAt: null }),
      refresh: async () => {
        entered();
        await gate;
        return { accessToken: "late-access", refreshToken: "late-refresh", expiresAt: null };
      },
      revoke: async (token) => {
        if (!online.value) throw new TypeError("Network request failed");
        revoked.push(token);
      },
    };
    const keychain = faultyKeychain({ [keys.refresh]: "saved" });
    const record = memorySignOutRecord();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await session.restore();
    const pending = session.token();
    await refreshing;
    // The Keychain refuses every change, so neither token can be kept or deleted.
    keychain.faults.write.add(keys.refresh);
    keychain.faults.write.add(revokeKeys.list);
    keychain.faults.write.add(revokeKeys.next);
    await session.signOut();
    release();
    await expect(pending).rejects.toBeInstanceOf(SessionExpired);
    await settledRevocations();
    expect(revoked).toEqual([]);

    keychain.heal();
    online.value = true;
    expect(await session.finishSignOut()).toBe(true);
    await settledRevocations();
    expect(new Set(revoked)).toEqual(new Set(["saved", "late-refresh"]));
    expect(keychain.values.size).toBe(0);
  });

  test("a rotated token the Keychain won't save is kept to revoke", async () => {
    const { oauth, calls } = fakeOAuth();
    const keychain = faultyKeychain({ [keys.refresh]: "saved" });
    keychain.faults.remove = false;
    const session = new Session(oauth, keychain.store);
    await session.restore();
    keychain.faults.write.add(keys.refresh);
    await expect(session.token()).rejects.toThrow("The Keychain could not save the item.");
    expect(keychain.values.get(keys.refresh)).toBe("saved");
    await settledRevocations();
    expect(calls.revoke).toEqual(["refresh-1"]);
    expect(keychain.values.has(revokeKeys.list)).toBe(false);
  });

  test("a token held while signed in again is revoked when the app comes back", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const refreshing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const online = { value: false };
    const revoked: string[] = [];
    const oauth: OAuthClient = {
      authorize: async () => ({ accessToken: "b-access", refreshToken: "b-refresh", expiresAt: null }),
      refresh: async () => {
        entered();
        await gate;
        return { accessToken: "late-access", refreshToken: "late-refresh", expiresAt: null };
      },
      revoke: async (token) => {
        if (!online.value) throw new TypeError("Network request failed");
        revoked.push(token);
      },
    };
    const keychain = faultyKeychain({ [keys.refresh]: "saved" });
    keychain.faults.remove = false;
    const session = new Session(oauth, keychain.store, Date.now, memorySignOutRecord());
    await session.restore();
    const pending = session.token();
    await refreshing;
    await session.signOut();
    await session.signIn();
    // The old refresh returns while the Keychain won't keep it and Clerk is unreachable.
    keychain.faults.write.add(revokeKeys.list);
    keychain.faults.write.add(revokeKeys.next);
    release();
    await expect(pending).rejects.toBeInstanceOf(SessionExpired);
    await settledRevocations();
    expect(revoked).toEqual([]);

    keychain.heal();
    online.value = true;
    await session.retryRevocations();
    await settledRevocations();
    expect(new Set(revoked)).toEqual(new Set(["saved", "late-refresh"]));
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    expect(keychain.values.get(keys.refresh)).toBe("b-refresh");
    expect(keychain.values.has(revokeKeys.list)).toBe(false);
  });

  test("signing in waits while the token an unfinished sign-out left can't be kept", async () => {
    let issued = 0;
    // Clerk issues a new refresh token for each sign-in.
    const oauth: OAuthClient = {
      ...offlineClerk().oauth,
      authorize: async () => ({ accessToken: "new-access", refreshToken: `new-refresh-${++issued}`, expiresAt: null }),
    };
    const keychain = faultyKeychain({ [keys.refresh]: "token-a", [revokeKeys.next]: "token-0" });
    keychain.faults.read.add(revokeKeys.list);
    const record = memorySignOutRecord();
    await record.set();
    const session = new Session(oauth, keychain.store, Date.now, record);
    await expect(session.signIn()).rejects.toThrow("Sign-in didn't finish. Try again.");
    expect(keychain.values.get(keys.refresh)).toBe("token-a");
    expect(await record.pending()).toBe(true);

    keychain.heal();
    await session.signIn();
    expect(session.getState()).toEqual({ status: "signedIn", owner: null });
    expect(keychain.values.get(keys.refresh)).toBe("new-refresh-2");
    // The first attempt's token, which nothing could keep then, is kept to revoke too.
    expect(new Set(JSON.parse(keychain.values.get(revokeKeys.list) ?? "[]"))).toEqual(
      new Set(["token-a", "token-0", "new-refresh-1"]),
    );
  });
});
