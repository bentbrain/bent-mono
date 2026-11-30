import type { Session } from "./session";

/**
 * What signing out deletes from this iPhone, besides the sign-in. `forget`
 * deletes an account's records, queue, drafts and stored contract.
 */
export type DeviceCleanup = {
  forget(owner: string): void;
  clearPickerCopies(): void;
  clearImages(): Promise<void>;
  /** Clears the widget; "failed" when it still shows the account. */
  clearWidget(): Promise<string>;
};

/** Removes the account's data, including the widget, from this iPhone. */
export async function forgetDeviceAccount(owner: string, cleanup: DeviceCleanup) {
  cleanup.forget(owner);
  cleanup.clearPickerCopies();
  await cleanup.clearImages();
  if ((await cleanup.clearWidget()) === "failed") throw new Error("The widget still shows account data. Try again.");
  return true;
}

/**
 * Signs out from Settings and deletes what this iPhone keeps for `owner`.
 * `beforeSignOut` stops syncing first.
 */
export async function signOutAndForget(
  session: Pick<Session, "signOut">,
  owner: string,
  cleanup: DeviceCleanup,
  beforeSignOut: () => void = () => undefined,
) {
  beforeSignOut();
  let cleared = false;
  await session.signOut(async () => {
    cleared = await forgetDeviceAccount(owner, cleanup);
  });
  return cleared;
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
