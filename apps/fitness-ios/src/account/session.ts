/**
 * The signed-in Fitness account on this iPhone.
 *
 * Signing in runs Clerk's OAuth sign-in once and keeps the refresh token in
 * the Keychain on this iPhone only, readable after the first unlock since
 * restart, as the Health device key is. Access tokens stay in memory and are refreshed shortly before they
 * expire. One refresh runs at a time; callers waiting for a token share it.
 * A refresh Clerk refuses ends the session. A refresh that cannot reach
 * Clerk keeps the session, so the app works offline with its saved data.
 *
 * Ending a sign-in records it in a `SignOutRecord` outside the Keychain
 * before the refresh token is deleted, and clears the record only once the
 * token is gone. While the record is set, the saved token is never used:
 * `restore()` deletes it instead of opening the account.
 */
export type Tokens = { accessToken: string; refreshToken: string | null; expiresAt: number | null };

export type OAuthClient = {
  authorize(): Promise<Tokens>;
  refresh(refreshToken: string): Promise<Tokens>;
  revoke(refreshToken: string): Promise<void>;
};

export type SecretStore = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
};

/**
 * Records that the sign-in saved in the Keychain must not be used, because
 * signing out has started and the refresh token may still be there. It's
 * kept outside the Keychain, so it holds when the Keychain refuses changes.
 */
export type SignOutRecord = {
  pending(): boolean | Promise<boolean>;
  set(): void | Promise<void>;
  clear(): void | Promise<void>;
};

/** A record held in memory, for tests. */
export function memorySignOutRecord(): SignOutRecord {
  let pending = false;
  return {
    pending: () => pending,
    set: () => void (pending = true),
    clear: () => void (pending = false),
  };
}

/** Runs `work`, turning a synchronous throw into a rejection. */
const attempt = <T>(work: () => T | Promise<T>) => Promise.resolve().then(work);

/** Clerk refused the refresh token, so the user must sign in again. */
export class SessionExpired extends Error {
  constructor() {
    super("Your Fitness sign-in ended. Sign in again to continue.");
  }
}
/** Thrown by `OAuthClient.refresh` when Clerk refused the token. */
export class RefreshRejected extends Error {}

export type AccountState =
  | { status: "loading" }
  /** Signing out: no requests are made while this iPhone's data is removed. */
  | { status: "signingOut" }
  /**
   * Signing out couldn't delete the sign-in from the Keychain. The account
   * stays closed while the deletion is tried again; `message` is shown on the
   * sign-in screen once it succeeds.
   */
  | { status: "signOutUnfinished"; message?: string }
  | { status: "signedOut"; message?: string }
  | { status: "signedIn"; owner: string | null };

/** What `restore()` found, read in the credential queue. */
type Restored =
  | { status: "loading" | "signedOut" | "signOutUnfinished" }
  | { status: "signedIn"; owner: string | null; voice: string };

/**
 * Written in place of the refresh token when the token can't be deleted, so
 * neither a relaunch nor an older build opens the account: every build reads
 * an empty token as signed out. If the Keychain won't keep an empty value,
 * `refusedToken` goes there instead, a token Clerk refuses.
 */
const signedOutToken = "";
const refusedToken = "fitness.signed-out";
const isMarker = (value: string | null | undefined) => value === signedOutToken || value === refusedToken;

const keys = {
  refresh: "fitness.account.refresh.v1",
  owner: "fitness.account.owner.v1",
  watchVoice: "fitness.account.watch-voice.v1",
  /**
   * Refresh tokens replaced by `signedOutToken`, as a JSON list, each kept to
   * ask Clerk again to revoke it until Clerk confirms.
   */
  revoke: "fitness.account.revoke.v1",
  /**
   * One more such token, kept on its own when the list can't be read or
   * written, and moved to the list once it can.
   */
  revokeNext: "fitness.account.revoke-next.v1",
};
/** SHA-256 of `text` as lowercase hex, where the runtime has Web Crypto. */
async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Refresh this long before the access token expires. */
const marginMs = 60_000;

export class Session {
  private state: AccountState = { status: "loading" };
  private listeners = new Set<() => void>();
  private access: { token: string; expiresAt: number | null } | null = null;
  private refreshing: Promise<string> | null = null;
  private voiceScope: string | null = null;
  /**
   * Changes at each sign-in and sign-out. Work that began under an earlier
   * generation, such as a refresh or a request, must not act on this one.
   */
  private current = 0;
  /** Keychain writes and removals run one at a time, in the order requested. */
  private credentials: Promise<unknown> = Promise.resolve();
  /**
   * A deletion failed in this process and the sign-in may still be saved,
   * which holds even when the sign-out record couldn't be written.
   */
  private leftover = false;
  /**
   * Tokens Clerk issued that the app doesn't keep and couldn't keep to
   * revoke yet. Each launch or retry tries to keep and revoke them again.
   */
  private unkept = new Set<string>();
  /** The generation whose sign-in saved, or restored, the current token. */
  private stored = -1;

  constructor(
    private readonly oauth: OAuthClient,
    private readonly secrets: SecretStore,
    private readonly now: () => number = Date.now,
    private readonly signOuts: SignOutRecord = memorySignOutRecord(),
    /**
     * A one-way fingerprint of a refresh token, which tells one saved
     * sign-in from another without keeping the token outside the Keychain.
     */
    private readonly fingerprint: (token: string) => Promise<string> = sha256,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getState = () => this.state;
  /** The current sign-in generation. */
  generation = () => this.current;
  watchVoiceScope = () => (this.state.status === "signedIn" ? this.voiceScope : null);
  private set(state: AccountState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  /**
   * Runs a Keychain change after every change requested before it. Each one
   * checks the generation inside, so a change for an ended sign-in never
   * lands after, or on top of, a later sign-out or sign-in.
   */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.credentials.then(work, work);
    this.credentials = run.catch(() => undefined);
    return run;
  }

  /**
   * Reads the saved sign-in. When a sign-out hasn't finished, it deletes the
   * saved sign-in instead of opening it. While the sign-out record or the
   * saved token can't be read, the state stays `loading` and nothing is
   * deleted; the app calls this again until they can be read.
   */
  async restore() {
    const generation = this.current;
    // Retries queued while an earlier call was reading do nothing once the
    // state has moved on from `loading`.
    const opening = () => generation === this.current && this.state.status === "loading";
    if (!opening()) return;
    const restored = await this.exclusive(async (): Promise<Restored | null> => {
      if (!opening()) return null;
      const { pending, recorded, saved: refresh } = await this.inspect();
      if (pending) {
        const { token, removed } = await this.removeSignIn(recorded);
        if (token) this.revokeLater(token);
        return { status: removed ? "signedOut" : "signOutUnfinished" };
      }
      await this.revokeKept();
      if (refresh === undefined) return { status: "loading" };
      if (!refresh) return { status: "signedOut" };
      // A saved sign-in that can't be ruled out as signed out stays closed.
      if (pending === null) return { status: "loading" };
      const owner = await this.secrets.get(keys.owner).catch(() => null);
      const voice = await this.secrets.get(keys.watchVoice).catch(() => null);
      this.stored = generation;
      return { status: "signedIn", owner, voice: voice ?? (await this.newVoiceScope()) };
    });
    if (!restored || !opening()) return;
    this.voiceScope = restored.status === "signedIn" ? restored.voice : null;
    this.set(
      restored.status === "signedIn" ? { status: "signedIn", owner: restored.owner } : { status: restored.status },
    );
  }

  private async newVoiceScope() {
    const value = crypto.randomUUID();
    await this.secrets.set(keys.watchVoice, value).catch(() => undefined);
    return value;
  }

  /**
   * The fingerprint of the sign-in saved in the Keychain, read without
   * opening it. Null when none is saved; undefined while the saved token or
   * its fingerprint can't be read. Runs in the credential queue.
   */
  savedFingerprint = () =>
    this.exclusive(async (): Promise<string | null | undefined> => {
      const saved = await this.secrets.get(keys.refresh).then(
        (value) => value,
        () => undefined,
      );
      if (saved === undefined) return undefined;
      if (!saved || isMarker(saved)) return null;
      return this.fingerprint(saved).catch(() => undefined);
    });

  /** Runs the sign-in and keeps its tokens. Throws when sign-in fails or is cancelled. */
  async signIn() {
    const generation = ++this.current;
    const tokens = await this.oauth.authorize();
    if (!tokens.refreshToken)
      throw new Error("Clerk did not return a refresh token. Allow offline access when you sign in.");
    const refreshToken = tokens.refreshToken;
    const voice = await this.exclusive(async () => {
      if (generation !== this.current) {
        await this.discard(refreshToken);
        throw new SessionExpired();
      }
      try {
        // A record that can't be read counts as an unfinished sign-out here.
        // It's finished before the new token is saved, so the new token is
        // never left where a relaunch could open it after a failed sign-in.
        if ((await this.signOutPending()) !== false) await this.discardLeftover();
        await this.secrets.remove(keys.owner);
        await this.secrets.set(keys.refresh, refreshToken);
      } catch (error) {
        // The Keychain didn't keep the new sign-in, so nothing can use it.
        await this.discard(refreshToken);
        throw error;
      }
      this.stored = generation;
      return this.newVoiceScope();
    });
    // A sign-out during the Keychain write closed this sign-in; its own
    // cleanup, queued after the write, removes the token again.
    if (generation !== this.current) throw new SessionExpired();
    this.access = { token: tokens.accessToken, expiresAt: tokens.expiresAt };
    this.voiceScope = voice;
    this.set({ status: "signedIn", owner: null });
    void this.retryRevocations();
  }

  /**
   * Before a new sign-in is saved, finishes an unfinished sign-out: revokes
   * the token it left, deletes it or overwrites it with `signedOutToken`, and
   * only then clears the record. Runs in the credential queue.
   */
  private async discardLeftover() {
    const saved = await this.secrets.get(keys.refresh).then(
      (value) => value,
      () => undefined,
    );
    const previous = saved && !isMarker(saved) ? saved : null;
    // The left token is replaced below, so it's kept to revoke first, and
    // the sign-in waits while it can't be read or kept.
    if (saved === undefined || (previous && !(await this.stage(previous))))
      throw new Error("Sign-in didn't finish. Try again.");
    if (previous) this.revokeLater(previous);
    await this.revokeKept();
    try {
      await this.secrets.remove(keys.refresh).catch(() => this.overwriteToken());
      await attempt(() => this.signOuts.clear());
    } catch {
      throw new Error("Sign-in didn't finish. Try again.");
    }
    this.leftover = false;
  }

  /** Writes `signedOutToken` over the refresh token, or `refusedToken`; rejects if neither is kept. */
  private overwriteToken() {
    return this.secrets.set(keys.refresh, signedOutToken).catch(() => this.secrets.set(keys.refresh, refusedToken));
  }

  /**
   * Asks Clerk again to revoke each token kept from an earlier sign-out,
   * except `except`, which the caller revokes itself, and
   * moves a token kept on its own into the list once the list can take it.
   * Runs in the credential queue.
   */
  private async revokeKept(except: string | null = null) {
    for (const token of this.unkept) if (await this.stage(token)) this.unkept.delete(token);
    const next = await this.secrets.get(keys.revokeNext).catch(() => null);
    if (
      next &&
      (await this.keep(next).then(
        () => true,
        () => false,
      ))
    )
      await this.secrets.remove(keys.revokeNext).catch(() => undefined);
    const kept = await this.kept().catch(() => []);
    for (const token of new Set([...kept, ...(next ? [next] : []), ...this.unkept]))
      if (token !== except) this.revokeLater(token);
  }

  /**
   * Keeps `token` to revoke, in the list or, when the list can't take it, in
   * its own entry while that's free. Returns whether it's kept. Runs in the
   * credential queue.
   */
  private async stage(token: string) {
    if (
      await this.keep(token).then(
        () => true,
        () => false,
      )
    )
      return true;
    const next = await this.secrets.get(keys.revokeNext).then(
      (value) => value,
      () => undefined,
    );
    if (next === token) return true;
    if (next !== null) return false;
    return this.secrets.set(keys.revokeNext, token).then(
      () => true,
      () => false,
    );
  }

  /**
   * Keeps a token Clerk issued that the app doesn't keep, to revoke, and
   * asks Clerk to revoke it now. While it can't be kept in the Keychain,
   * this process keeps it and tries again at each launch or retry. Runs in
   * the credential queue.
   */
  private async discard(token: string) {
    if (!(await this.stage(token))) this.unkept.add(token);
    this.revokeLater(token);
  }

  /**
   * Forgets `token` once Clerk has revoked it, unless the Keychain still
   * holds it as the saved sign-in, where the kept copy shows it was signed
   * out. Runs in the credential queue.
   */
  private async forget(token: string) {
    const saved = await this.secrets.get(keys.refresh).then(
      (value) => value,
      () => undefined,
    );
    this.unkept.delete(token);
    if (saved === undefined || saved === token) return;
    await this.keep(token, false).catch(() => undefined);
    if ((await this.secrets.get(keys.revokeNext).catch(() => null)) === token)
      await this.secrets.remove(keys.revokeNext).catch(() => undefined);
  }

  /** The tokens kept to revoke. Rejects when the Keychain can't be read. Runs in the credential queue. */
  private async kept(): Promise<string[]> {
    const value = await this.secrets.get(keys.revoke);
    if (!value) return [];
    try {
      const list: unknown = JSON.parse(value);
      return Array.isArray(list) ? list.filter((token): token is string => typeof token === "string") : [];
    } catch {
      return [];
    }
  }

  /**
   * Keeps `token` to revoke, beside every token kept already, or forgets it.
   * The list is read once, and nothing is written when it can't be read.
   * Runs in the credential queue.
   */
  private async keep(token: string, keep = true) {
    const kept = await this.kept();
    if (keep === kept.includes(token)) return;
    const list = kept.filter((value) => value !== token);
    if (keep) list.push(token);
    if (list.length) await this.secrets.set(keys.revoke, JSON.stringify(list));
    else await this.secrets.remove(keys.revoke);
  }

  /** Records the account Fitness reported for the sign-in of `generation`. */
  async setOwner(owner: string, generation: number) {
    if (generation !== this.current || this.state.status !== "signedIn" || this.state.owner === owner) return;
    const changingAccount = this.state.owner !== null;
    const saved = await this.exclusive(async () => {
      if (generation !== this.current) return null;
      const voice = changingAccount || !this.voiceScope ? await this.newVoiceScope() : this.voiceScope;
      await this.secrets.set(keys.owner, owner);
      return voice;
    });
    if (saved && generation === this.current) {
      this.voiceScope = saved;
      this.set({ status: "signedIn", owner });
    }
  }

  /**
   * An access token for Fitness. With `fresh`, a new one is issued even
   * when the current one is still valid, for a request that must not reuse
   * a token, such as connecting Apple Health.
   */
  async token({ fresh = false, generation }: { fresh?: boolean; generation?: number } = {}): Promise<string> {
    if (this.state.status !== "signedIn" || (generation !== undefined && generation !== this.current))
      throw new SessionExpired();
    const current = this.access;
    if (!fresh && current && (current.expiresAt === null || current.expiresAt - marginMs > this.now()))
      return current.token;
    return this.refresh();
  }

  /** The access token's expiry, after `token()`; null when unknown. */
  expiresAt() {
    return this.access?.expiresAt ?? null;
  }

  /** Discards the cached access token, after Fitness refused it. */
  invalidate(token: string) {
    if (this.access?.token === token) this.access = null;
  }

  /**
   * Refreshes the access token. A refresh that finishes after a sign-out or
   * a new sign-in revokes what it received and writes nothing, so it can
   * never restore an account that was signed out.
   */
  private refresh() {
    this.refreshing ??= (async () => {
      const generation = this.current;
      try {
        const saved = await this.secrets.get(keys.refresh);
        if (!saved || generation !== this.current) throw new SessionExpired();
        let tokens: Tokens;
        try {
          tokens = await this.oauth.refresh(saved);
        } catch (error) {
          if (error instanceof RefreshRejected) {
            if (generation === this.current) await this.end();
            throw new SessionExpired();
          }
          throw error;
        }
        const rotated = tokens.refreshToken;
        await this.exclusive(async () => {
          if (generation !== this.current) {
            if (rotated) await this.discard(rotated);
            throw new SessionExpired();
          }
          if (rotated && rotated !== saved)
            await this.secrets.set(keys.refresh, rotated).catch(async (error: unknown) => {
              // Nothing keeps the new token, so it's revoked, as it is when a
              // sign-out began while it was being written.
              await this.discard(rotated);
              throw error;
            });
        });
        if (generation !== this.current) throw new SessionExpired();
        this.access = { token: tokens.accessToken, expiresAt: tokens.expiresAt };
        return tokens.accessToken;
      } finally {
        if (generation === this.current) this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  /** Closes the session to new requests at once, before its credentials are removed. */
  private close(state: AccountState) {
    this.current++;
    this.refreshing = null;
    this.access = null;
    this.voiceScope = null;
    this.set(state);
  }

  /**
   * Clerk refused the token, so the account can't be used again; if the
   * Keychain keeps it, the record stops `restore()` from opening it and the
   * state is `signOutUnfinished` until `finishSignOut` deletes it.
   */
  private async end(message = "Your Fitness sign-in ended. Sign in again to continue.") {
    this.close({ status: "signingOut" });
    const generation = this.current;
    const { token, removed } = await this.exclusive(() => this.removeSignIn());
    if (generation === this.current) this.set({ status: removed ? "signedOut" : "signOutUnfinished", message });
    // Clerk already refused it; revoking it lets the app forget the copy kept to revoke.
    if (token) this.revokeLater(token);
  }

  /**
   * Whether a sign-out is unfinished, as it is when the record says so, the
   * token was replaced by `signedOutToken`, or the saved token is kept to
   * revoke. The record is read up to three times. `pending` is null while a
   * read that couldn't finish leaves it open; `recorded` says the record
   * itself was read as set; `saved` is the saved token, undefined when it
   * couldn't be read.
   */
  private async inspect(): Promise<{ pending: boolean | null; recorded: boolean; saved: string | null | undefined }> {
    let record: boolean | null = null;
    for (let tries = 0; tries < 3 && record === null; tries++)
      record = await attempt(() => this.signOuts.pending()).catch(() => null);
    const recorded = record === true;
    const saved = await this.secrets.get(keys.refresh).then(
      (value) => value,
      () => undefined,
    );
    if (this.leftover || recorded || isMarker(saved)) return { pending: true, recorded, saved };
    if (saved === undefined) return { pending: null, recorded, saved };
    // A token kept to revoke was signed out, even when the record couldn't be written.
    const kept = saved ? await this.isKept(saved) : false;
    if (kept !== false) return { pending: kept, recorded, saved };
    return { pending: record, recorded, saved };
  }

  private async signOutPending() {
    return (await this.inspect()).pending;
  }

  /** Whether `token` is kept to revoke, in the list or on its own; null when that can't be read. */
  private async isKept(token: string): Promise<boolean | null> {
    const next = await this.secrets.get(keys.revokeNext).then(
      (value) => value,
      () => undefined,
    );
    if (next === token) return true;
    const kept = await this.kept().then(
      (list) => list,
      () => undefined,
    );
    if (kept?.includes(token)) return true;
    return next === undefined || kept === undefined ? null : false;
  }

  /**
   * Deletes the saved sign-in. Runs in the credential queue. The sign-out
   * record is written first and cleared only once the refresh token is gone.
   * Returns the token that was saved, to revoke, and whether it's gone.
   */
  private async removeSignIn(
    confirmed = false,
    removing?: (fingerprint: string) => void,
  ): Promise<{ token: string | null; removed: boolean }> {
    // The record goes first, so a sign-out interrupted at any later step
    // stays closed. It's written on every attempt. When it can't be, a
    // record the caller read as set, or one read as set now, counts, and so
    // does one that can't be read. Only a record read as absent lets
    // deleting the token go ahead anyway.
    const recorded = await attempt(() => this.signOuts.set()).then(
      () => true,
      () =>
        confirmed ||
        attempt(() => this.signOuts.pending()).then(
          (pending) => pending,
          () => true,
        ),
    );
    const saved = await this.secrets.get(keys.refresh).then(
      (value) => value,
      () => undefined,
    );
    const token = saved && !isMarker(saved) ? saved : null;
    // Named before the token changes, so whatever happens next, a sign-in
    // saved later is told apart from this one.
    if (token && removing) await this.fingerprint(token).then(removing, () => undefined);
    // The token is kept to ask Clerk again to revoke it before it's deleted
    // or overwritten, so it's never lost before Clerk revokes it. While a
    // token can't be read or kept, it stays in place and the record keeps
    // this build signed out until a later attempt keeps it. Without the
    // record, it's deleted or overwritten anyway.
    const kept = token ? await this.stage(token) : saved !== undefined;
    if (!kept && recorded) {
      this.leftover = true;
      await this.revokeKept(token);
      return { token, removed: false };
    }
    try {
      await this.secrets.remove(keys.refresh);
    } catch {
      this.leftover = true;
      // Overwritten, so neither a relaunch nor an older build, which doesn't
      // read the record, can use it.
      await this.overwriteToken().catch(() => undefined);
      await this.revokeKept(token);
      return { token, removed: false };
    }
    this.leftover = false;
    await this.secrets.remove(keys.owner).catch(() => undefined);
    await this.secrets.remove(keys.watchVoice).catch(() => undefined);
    // A record left after the token is gone stops nothing; the next attempt clears it.
    await attempt(() => this.signOuts.clear()).catch(() => undefined);
    await this.revokeKept(token);
    return { token, removed: true };
  }

  /**
   * Asks Clerk again to revoke each token kept to revoke, and keeps in the
   * Keychain any this process holds, without touching the saved sign-in.
   * The app calls this after a sign-in and each time it comes to the
   * foreground while signed in.
   */
  retryRevocations() {
    return this.exclusive(() => this.revokeKept());
  }

  /**
   * Tries again to delete the sign-in an unfinished sign-out left, and asks
   * Clerk again to revoke it. The app calls this at launch, each time it
   * comes to the foreground while signed out, and from Try again. It deletes
   * only when the record or `signedOutToken` shows a sign-out is unfinished,
   * never because the record can't be read. Returns true once no saved
   * sign-in is left to delete.
   */
  async finishSignOut() {
    const { token, removed } = await this.exclusive(async () => {
      // A sign-in that saved its token since this retry was asked for is current.
      if (this.stored !== this.current) {
        const { pending, recorded } = await this.inspect();
        if (pending === true) return this.removeSignIn(recorded);
      }
      await this.revokeKept();
      return { token: null, removed: true };
    });
    if (token) this.revokeLater(token);
    const state = this.state;
    if (removed && state.status === "signOutUnfinished")
      this.set(state.message ? { status: "signedOut", message: state.message } : { status: "signedOut" });
    return removed;
  }

  /**
   * Asks Clerk to revoke a refresh token, without waiting. Revocation runs
   * outside the credential queue, so a slow request never holds up a
   * sign-out or a new sign-in. Once Clerk confirms, a copy kept to revoke
   * again is deleted.
   */
  private revokeLater(token: string) {
    void this.oauth.revoke(token).then(
      () => this.exclusive(() => this.forget(token)),
      () => undefined,
    );
  }

  /**
   * Signs out: refuses requests at once, removes the sign-in from the
   * Keychain, runs `cleanup` to delete this iPhone's copy of the account,
   * then shows the sign-in screen and asks Clerk to revoke the token. The
   * sign-in screen appears only once the Keychain and `cleanup` are done; if
   * `cleanup` fails, it says what was left. If the Keychain keeps the
   * sign-in, the state is `signOutUnfinished` until `finishSignOut` deletes it.
   * `removing` gets the fingerprint of the saved sign-in before the Keychain
   * changes; an error it throws is ignored.
   */
  async signOut(cleanup: () => Promise<void> = async () => undefined, removing?: (fingerprint: string) => void) {
    this.close({ status: "signingOut" });
    const { token: saved, removed } = await this.exclusive(() =>
      this.removeSignIn(false, (fingerprint) => {
        try {
          removing?.(fingerprint);
        } catch {
          // The request keeps its earlier fingerprint, or none.
        }
      }),
    );
    let message: string | undefined;
    try {
      await cleanup();
    } catch {
      message =
        "You're signed out, but some of your data on this iPhone could not be removed yet. Fitness tries again each time you open it.";
    }
    // A retry while `cleanup` ran may have deleted the sign-in already.
    const done = removed || (await this.exclusive(() => this.signOutPending())) === false;
    const status = done ? "signedOut" : "signOutUnfinished";
    this.set(message ? { status, message } : { status });
    if (saved) this.revokeLater(saved);
  }
}
