import type { Session } from "./session";

/**
 * What signing out deletes from this iPhone, besides the sign-in. `forget`
 * deletes an account's records, queue, drafts and stored contract.
 */
export type DeviceCleanup = {
  forget(owner: string): void;
  clearPickerCopies(): void;
  /** Deletes export files a share sheet left, including full exports with photos. */
  clearExports(): void;
  clearImages(): Promise<void>;
  /** Clears the widget; "failed" when it still shows the account. */
  clearWidget(): Promise<string>;
};

/**
 * An account whose data signing out still has to delete from this iPhone.
 * `signOut` stays true until the sign-out that saved it has removed the
 * sign-in or kept it closed. `id` tells one request for an account from a
 * later one.
 */
type CleanupRequest = { owner: string; id: string; signOut: boolean };

/**
 * The cleanup requests kept on this iPhone. A request is saved before the
 * sign-in is removed and deleted once the account's data is gone, so a
 * sign-out that iOS ends midway is finished at the next launch. Changes to
 * a request apply only while it's the account's current request.
 */
export type CleanupRequests = {
  list(): CleanupRequest[];
  /** Saves a request before signing out. */
  add(owner: string): void;
  /** The sign-out has finished; only the account's data is left to delete. */
  signedOut(request: CleanupRequest): void;
  /** The account opened again on this iPhone, so its data stays. */
  opened(owner: string): void;
  remove(request: CleanupRequest): void;
};

/** Removes the account's data, including the widget, from this iPhone. */
export async function forgetDeviceAccount(owner: string, cleanup: DeviceCleanup) {
  cleanup.forget(owner);
  cleanup.clearPickerCopies();
  cleanup.clearExports();
  await cleanup.clearImages();
  if ((await cleanup.clearWidget()) === "failed") throw new Error("The widget still shows account data. Try again.");
  return true;
}

/**
 * Deletes the data of each requested account, then its request. Throws
 * when any account's data is left; its request stays, to try again.
 */
async function forgetRequested(pending: CleanupRequest[], requests: CleanupRequests, cleanup: DeviceCleanup) {
  let failed: unknown = null;
  for (const request of pending) {
    try {
      await forgetDeviceAccount(request.owner, cleanup);
      requests.remove(request);
    } catch (error) {
      failed ??= error;
    }
  }
  if (failed) throw failed;
  return true;
}

/**
 * Records that each request's sign-out has finished, so only its data is
 * left to delete. Throws when a request still asks to sign out.
 */
function markSignedOut(pending: CleanupRequest[], requests: CleanupRequests) {
  let failed: unknown = null;
  for (const request of pending)
    if (request.signOut)
      try {
        requests.signedOut(request);
      } catch (error) {
        failed ??= error;
      }
  if (failed) throw failed;
}

/**
 * Signs out with `session`, deleting the data of each requested account.
 * Once `session.signOut` returns, the sign-in is gone or kept closed (#156),
 * so each request left only asks for the data to be deleted.
 */
async function signOutAndForgetAll(
  session: Pick<Session, "signOut">,
  pending: CleanupRequest[],
  cleanup: DeviceCleanup,
  requests: CleanupRequests,
) {
  let cleared = false;
  await session.signOut(async () => {
    cleared = await forgetRequested(pending, requests, cleanup);
  });
  if (!cleared)
    try {
      markSignedOut(pending, requests);
    } catch {
      // A request left asking to sign out stops the next sign-in until it's marked; see `beforeSignIn`.
    }
  return cleared;
}

/**
 * Signs out from Settings and deletes what this iPhone keeps for `owner`.
 * `beforeSignOut` stops syncing first. The request to delete the data is
 * saved before the sign-in is removed and kept until the data is gone.
 * When the request can't be saved, the data is deleted before the sign-in
 * is removed instead, so no order of interruption leaves the data behind a
 * signed-out screen.
 */
export async function signOutAndForget(
  session: Pick<Session, "signOut">,
  owner: string,
  cleanup: DeviceCleanup,
  requests: CleanupRequests,
  beforeSignOut: () => void = () => undefined,
) {
  beforeSignOut();
  let request: CleanupRequest | undefined;
  try {
    requests.add(owner);
    request = requests.list().find((item) => item.owner === owner && item.signOut);
  } catch {
    request = undefined;
  }
  if (request) return signOutAndForgetAll(session, [request], cleanup, requests);
  let cleared = false;
  let failed = false;
  try {
    cleared = await forgetDeviceAccount(owner, cleanup);
  } catch {
    failed = true;
  }
  await session.signOut(async () => {
    if (failed) throw new Error("Some of this iPhone's data could not be removed.");
  });
  return cleared;
}

/**
 * Opens the saved sign-in at launch. A sign-out that iOS ended before it
 * deleted an account's data is finished first: the sign-in is removed and
 * the data deleted while the app still shows it's opening, so no screen
 * shows that account. Data left by a sign-out that did finish is deleted
 * again before the saved sign-in opens. While the requests can't be read,
 * the state stays `loading` and the app calls this again.
 */
export async function openSavedSignIn(
  session: Pick<Session, "getState" | "restore" | "signOut">,
  requests: CleanupRequests,
  cleanup: DeviceCleanup,
) {
  if (session.getState().status !== "loading") return;
  let pending: CleanupRequest[];
  try {
    pending = requests.list();
  } catch {
    return;
  }
  if (pending.some((request) => request.signOut)) {
    await signOutAndForgetAll(session, pending, cleanup, requests);
    return;
  }
  if (pending.length) await forgetRequested(pending, requests, cleanup).catch(() => undefined);
  await session.restore();
}

/**
 * Run before signing in, which the app offers only once the sign-in screen
 * shows, so every earlier sign-out has removed its sign-in. Marks requests
 * still asking to sign out as finished, so the next launch never ends the
 * new sign-in. Throws when one can't be marked; the sign-in waits.
 */
export function beforeSignIn(requests: CleanupRequests) {
  try {
    markSignedOut(requests.list(), requests);
  } catch {
    throw new Error("Sign-in didn't finish. Try again.");
  }
}

/**
 * Tries again to delete the data a sign-out left on this iPhone. The app
 * calls this each time it comes to the foreground while signed out. Returns
 * true once nothing is left to delete.
 */
export async function finishDeviceCleanup(requests: CleanupRequests, cleanup: DeviceCleanup) {
  try {
    const pending = requests.list();
    return pending.length ? await forgetRequested(pending, requests, cleanup) : true;
  } catch {
    return false;
  }
}

/**
 * Keeps the account's data on this iPhone now that it's open again, by
 * dropping a request a failed sign-out left for it. Returns false when the
 * request can't be dropped, so the account stays closed: a later launch
 * would delete what it saves.
 */
export function keepAccountData(owner: string, requests: CleanupRequests) {
  try {
    requests.opened(owner);
    return !requests.list().some((request) => request.owner === owner);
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
