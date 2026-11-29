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

/**
 * Signs out and deletes what this iPhone keeps for `owner`. Every sign-out
 * a person starts goes through here, from Settings or from the screen
 * shown when an account doesn't open. `beforeSignOut` stops syncing first.
 */
export function signOutAndForget(
  session: Pick<Session, "signOut">,
  owner: string,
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

/** The choices a sign-out confirmation offers, in order. */
export type SignOutChoice = { label: string; style?: "cancel" | "destructive"; run?: () => void };

/**
 * Signs out at once when nothing waits on this iPhone, and otherwise asks
 * first with `message`, offering to export the waiting changes, as Settings
 * does.
 */
export function confirmSignOut({
  unsaved,
  message,
  ask,
  exportPending,
  signOut,
}: {
  unsaved: number;
  message: string;
  ask: (title: string, message: string, choices: SignOutChoice[]) => void;
  exportPending: () => void;
  signOut: () => void;
}) {
  if (unsaved === 0) return signOut();
  ask("Sign out of bent Fitness?", message, [
    { label: "Cancel", style: "cancel" },
    { label: "Export pending changes", run: exportPending },
    { label: "Sign out", style: "destructive", run: signOut },
  ]);
}

/**
 * Signing out from the screen shown when an account doesn't open. When
 * Clerk named the account the sign-in belongs to, it signs out of that
 * account as Settings does: it asks first when that account has changes
 * or typed values waiting, offers to export them, and deletes that
 * account's data. It never exports or deletes another account's. When the
 * account isn't known, it ends the sign-in and leaves this iPhone's data
 * as it is.
 */
export function signOutFromAccountError({
  session,
  unsavedFor,
  message,
  ask,
  share,
  cleanup,
}: {
  session: Pick<Session, "signOut" | "signedInAs">;
  unsavedFor: (owner: string) => { count: number; export(): string };
  message: (unsaved: number) => string;
  ask: (title: string, message: string, choices: SignOutChoice[]) => void;
  share: (text: string) => void;
  cleanup: DeviceCleanup;
}) {
  const account = session.signedInAs();
  if (!account) return void session.signOut();
  const unsaved = unsavedFor(account);
  confirmSignOut({
    unsaved: unsaved.count,
    message: message(unsaved.count),
    ask,
    exportPending: () => share(unsaved.export()),
    signOut: () => void signOutAndForget(session, account, cleanup),
  });
}
