import type { Session } from "./session";

/**
 * What signing out deletes from this iPhone, besides the sign-in. `forget`
 * deletes an account's records, queue, drafts and stored contract, or,
 * with no owner, every account's, as when the sign-in's account isn't
 * known yet.
 */
export type DeviceCleanup = {
  forget(owner: string | null): void;
  clearPickerCopies(): void;
  clearImages(): Promise<void>;
  /** Clears the widget; "failed" when it still shows the account. */
  clearWidget(): Promise<string>;
};

/**
 * Signs out and deletes what this iPhone keeps for `owner`. Every sign-out
 * a person starts goes through here, from Settings or from the screen
 * shown when an account doesn't open. `beforeSignOut` stops syncing first.
 */
export function signOutAndForget(
  session: Pick<Session, "signOut">,
  owner: string | null,
  cleanup: DeviceCleanup,
  beforeSignOut: () => void = () => undefined,
) {
  beforeSignOut();
  return session.signOut(async () => {
    cleanup.forget(owner);
    cleanup.clearPickerCopies();
    await cleanup.clearImages();
    // The session cleared the widget when it closed; this waits for that and reports a failure.
    if ((await cleanup.clearWidget()) === "failed") throw new Error("The widget still shows this account.");
  });
}
