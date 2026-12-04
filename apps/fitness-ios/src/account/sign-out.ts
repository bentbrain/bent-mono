import type { Session } from "./session";

/**
 * What signing out deletes from this iPhone, besides the sign-in. `forget`
 * deletes an account's records, queue, drafts and stored contract.
 */
export type DeviceCleanup = {
  forget(owner: string): void;
  /** Deletes the photo picker's temporary copies; throws when they're still there. */
  clearPickerCopies(): void;
  /** Deletes export files a share sheet left, including full exports with photos. */
  clearExports(): void;
  clearImages(): Promise<void>;
  /** Clears the widget; "failed" when it still shows the account. */
  clearWidget(): Promise<string>;
  /**
   * For a retry while signed out: false once a sign-in has started, which
   * stops the cleanup before its next step.
   */
  active?(): boolean;
};

/** Thrown when a sign-in started during a cleanup retry, which stops it. */
class CleanupStopped extends Error {
  constructor() {
    super("A sign-in started, so this iPhone's cleanup stopped. It runs again while signed out.");
  }
}

/**
 * An account whose data signing out still has to delete from this iPhone.
 * `signOut` stays true until the sign-out that saved it has removed the
 * sign-in or kept it closed, and `rows` until the account's records, queue
 * and drafts are deleted. `tag` names the sign-in the request ends, and
 * `reopen` a later sign-in of this build, which deletes the data before its
 * sync starts; both are the per-sign-in tag in the Keychain. `id` tells one
 * request for an account from a later one.
 */
export type CleanupRequest = {
  owner: string;
  id: string;
  signOut: boolean;
  rows: boolean;
  tag: string | null;
  reopen: string | null;
};

/**
 * The cleanup requests kept on this iPhone. A request is saved before the
 * sign-in is removed and deleted once the account's data is gone, so a
 * sign-out that iOS ends midway is finished at the next launch. Changes to
 * a request apply only while it's the account's current request.
 */
export type CleanupRequests = {
  list(): CleanupRequest[];
  /** Saves a request before signing out of the sign-in tagged `tag` and returns it. */
  add(owner: string, tag?: string | null): CleanupRequest;
  /** The sign-out has finished; only the account's data is left to delete. */
  signedOut(request: CleanupRequest): void;
  /** The account's records, queue and drafts are gone. */
  rowsDeleted(request: CleanupRequest): void;
  /** A sign-in of this build, tagged `tag`, is starting after the request. */
  reopenedBy(request: CleanupRequest, tag: string): void;
  remove(request: CleanupRequest): void;
};

/** Removes the account's data, including the widget, from this iPhone. */
export async function forgetDeviceAccount(owner: string, cleanup: DeviceCleanup) {
  // Each step runs even when one before it failed; the failures are reported together.
  const failures: string[] = [];
  const step = async (work: () => unknown) => {
    // A sign-in that started stops the cleanup before it touches anything of the new sign-in's.
    if (cleanup.active && !cleanup.active()) throw new CleanupStopped();
    try {
      await work();
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  };
  await step(() => cleanup.forget(owner));
  await step(() => cleanup.clearPickerCopies());
  await step(() => cleanup.clearExports());
  await step(() => cleanup.clearImages());
  await step(async () => {
    if ((await cleanup.clearWidget()) === "failed") throw new Error("The widget still shows account data. Try again.");
  });
  if (cleanup.active && !cleanup.active()) throw new CleanupStopped();
  if (failures.length) throw new Error(`Some of this iPhone's data could not be removed. ${failures.join(" ")}`);
  return true;
}

/**
 * Removes what `request` asks for. The account's rows are deleted only until
 * the request records that they're gone, so a later retry, after an older
 * build signed in to the account again, never deletes that build's data.
 */
function forgetRequest(request: CleanupRequest, requests: CleanupRequests, cleanup: DeviceCleanup) {
  return forgetDeviceAccount(request.owner, {
    ...cleanup,
    forget: (owner) => {
      if (!request.rows) return;
      cleanup.forget(owner);
      requests.rowsDeleted(request);
    },
  });
}

/**
 * Deletes the data of each requested account. A request whose sign-in is
 * gone is then removed; one still asking to sign out stays, so the sign-in
 * is never left without a durable record of the sign-out. Throws when any
 * account's data is left; its request stays, to try again.
 */
async function forgetRequested(
  pending: CleanupRequest[],
  requests: CleanupRequests,
  cleanup: DeviceCleanup,
  signInGone: () => boolean,
) {
  let failed: unknown = null;
  for (const request of pending) {
    try {
      await forgetRequest(request, requests, cleanup);
      if (!request.signOut || signInGone()) requests.remove(request);
    } catch (error) {
      if (error instanceof CleanupStopped) throw error;
      failed ??= error;
    }
  }
  if (failed) throw failed;
  return true;
}

/**
 * Records that each request's sign-in is gone, so only its data is left to
 * delete. Throws when a request still asks to sign out.
 */
function markSignedOut(pending: CleanupRequest[], requests: CleanupRequests) {
  for (const request of pending) if (request.signOut) requests.signedOut(request);
  if (requests.list().some((request) => request.signOut)) throw new Error("A sign-out is still recorded.");
}

/**
 * Signs out with `session`, deleting the data of each requested account.
 * Requests stay until the sign-in is gone; while the Keychain keeps it, the
 * state is `signOutUnfinished` and each launch ends the sign-in again.
 */
async function signOutAndForgetAll(
  session: Pick<Session, "getState" | "signOut">,
  pending: CleanupRequest[],
  cleanup: DeviceCleanup,
  requests: CleanupRequests,
) {
  let cleared = false;
  await session.signOut(async () => {
    cleared = await forgetRequested(pending, requests, cleanup, () => false);
  });
  // Changes name each request's ID, so the list isn't read again.
  if (session.getState().status === "signedOut")
    for (const request of pending)
      try {
        if (cleared) requests.remove(request);
        else if (request.signOut) requests.signedOut(request);
      } catch {
        // A request left asking to sign out holds the next sign-in; see `beforeSignIn`.
      }
  return cleared;
}

/** Thrown when signing out can't save its request, so the account stays open. */
export class SignOutNotStarted extends Error {
  constructor() {
    super("Fitness couldn't update this iPhone's storage, so you're still signed in. Try again.");
  }
}

/**
 * Signs out from Settings and deletes what this iPhone keeps for `owner`.
 * The request to delete the data is saved first and kept until the sign-in
 * and the data are gone; when it can't be saved, nothing changes and this
 * throws `SignOutNotStarted`. `beforeSignOut` then stops syncing.
 */
export async function signOutAndForget(
  session: Pick<Session, "getState" | "signOut" | "watchVoiceScope">,
  owner: string,
  cleanup: DeviceCleanup,
  requests: CleanupRequests,
  beforeSignOut: () => void = () => undefined,
) {
  let request: CleanupRequest;
  try {
    request = requests.add(owner, session.watchVoiceScope());
  } catch {
    throw new SignOutNotStarted();
  }
  // Clearing the exports first also stops any export still starting, so it
  // can't write a file once the sign-in is gone. A file left is cleared below.
  try {
    cleanup.clearExports();
  } catch {
    // Cleared again with the account's data, and at each launch.
  }
  beforeSignOut();
  return signOutAndForgetAll(session, [request], cleanup, requests);
}

/**
 * Opens the saved sign-in at launch. A sign-out that iOS ended before it
 * finished is finished first: the sign-in is removed and the data deleted
 * while the app still shows it's opening, so no screen shows that account.
 * Data left by a sign-out that did finish is deleted again before the saved
 * sign-in opens. A request saved before an older build, installed over this
 * one, signed in again applies only to that account's data and never ends
 * that sign-in; one for the account it signed in to is dropped, since its
 * data is now that sign-in's. While the requests or the Keychain can't be
 * read, the state stays `loading` and the app calls this again.
 */
export async function openSavedSignIn(
  session: Pick<Session, "getState" | "restore" | "signOut" | "savedSignIn">,
  requests: CleanupRequests,
  cleanup: DeviceCleanup,
) {
  if (session.getState().status !== "loading") return;
  let pending: CleanupRequest[];
  try {
    pending = requests.list();
    if (pending.length) {
      const saved = await session.savedSignIn();
      if (saved === undefined || session.getState().status !== "loading") return;
      pending = pending.flatMap((request) => {
        // A sign-in whose tag the request doesn't name started after it in
        // another build. Without a tag on either side, the request applies.
        const tag = saved?.tag;
        if (!tag || !request.tag || request.tag === tag || request.reopen === tag) return [request];
        if (saved.owner === null || saved.owner === request.owner) {
          requests.remove(request);
          return [];
        }
        if (request.signOut) requests.signedOut(request);
        return [{ ...request, signOut: false }];
      });
    }
  } catch {
    return;
  }
  if (pending.some((request) => request.signOut)) {
    await signOutAndForgetAll(session, pending, cleanup, requests);
    return;
  }
  if (pending.length) await forgetRequested(pending, requests, cleanup, () => true).catch(() => undefined);
  await session.restore();
}

/**
 * Run before signing in, which the app offers only on the sign-in screen,
 * once every earlier sign-in is gone. Marks requests still asking to sign
 * out as finished, so the next launch never ends the new sign-in, and names
 * the new sign-in's tag in every request, so its data is still deleted
 * before its sync starts. Returns the tag for the sign-in to keep. Throws
 * while any request still asks to sign out or lacks the tag; the sign-in
 * waits.
 */
export function beforeSignIn(requests: CleanupRequests) {
  const tag = crypto.randomUUID();
  try {
    markSignedOut(requests.list(), requests);
    for (const request of requests.list()) requests.reopenedBy(request, tag);
    if (requests.list().some((request) => request.reopen !== tag)) throw new Error("A request wasn't updated.");
  } catch {
    throw new Error("Sign-in didn't finish. Try again.");
  }
  return tag;
}

/**
 * Tries again to delete the data a sign-out left on this iPhone. The app
 * calls this each time it comes to the foreground while signed out.
 * `signInGone` says whether the sign-in is gone; until it is, requests
 * asking to sign out stay. Returns true once no data is left to delete.
 */
export async function finishDeviceCleanup(
  requests: CleanupRequests,
  cleanup: DeviceCleanup,
  signInGone: () => boolean,
) {
  try {
    const pending = requests.list();
    return pending.length ? await forgetRequested(pending, requests, cleanup, signInGone) : true;
  } catch {
    return false;
  }
}

/** Whether no request names `owner`; false when the requests can't be read. */
export function noCleanupRequest(owner: string, requests: CleanupRequests) {
  try {
    return !requests.list().some((request) => request.owner === owner);
  } catch {
    return false;
  }
}

/**
 * Run before an account's sync starts. When a sign-out couldn't delete the
 * account's data, it deletes it now, so changes the person discarded by
 * signing out are never sent, and drops the request only once that
 * succeeds. The widget is left to the new sign-in. Returns false when the
 * data can't be deleted or a sign-out is still recorded, so the account
 * stays closed. With no request, it writes nothing.
 */
export async function keepAccountData(owner: string, requests: CleanupRequests, cleanup: DeviceCleanup) {
  try {
    const own = () => requests.list().filter((request) => request.owner === owner);
    const pending = own();
    // Most launches have no request, so nothing is written.
    if (!pending.length) return true;
    if (pending.some((request) => request.signOut)) return false;
    for (const request of pending) {
      await forgetRequest(request, requests, { ...cleanup, clearWidget: async () => "cleared" });
      requests.remove(request);
    }
    return !own().length;
  } catch {
    return false;
  }
}

/**
 * Shown with Sign out on the screen shown when an account doesn't open,
 * where Fitness hasn't named the account yet.
 */
export const accountErrorSignOutNote =
  "Signing out here leaves your saved Fitness data on this iPhone; to remove it, sign in and sign out from Settings.";

/**
 * Signing out from the screen shown when an account doesn't open. It ends
 * the sign-in and leaves every account's data on this iPhone, since the
 * screen doesn't know which account the sign-in belongs to.
 */
export function signOutFromAccountError(session: Pick<Session, "signOut">) {
  return session.signOut();
}

/**
 * Shown when signing out couldn't remove the sign-in from this iPhone. The
 * app tries again at launch and each time it comes to the foreground.
 */
export const signOutUnfinishedNote =
  "Fitness couldn't remove your sign-in from this iPhone, so your account stays closed until it can. The app tries again each time you open it.";

/** Shown when Try again on that screen couldn't remove the sign-in either. */
export const signOutRetryFailedNote = "Your sign-in is still on this iPhone. Try again in a moment.";
