import { applicationId } from "expo-application";
import { getRandomBytes } from "expo-crypto";
import { openAuthSessionAsync, openBrowserAsync } from "expo-web-browser";
import { Alert } from "react-native";
import { cleanupRequests, deletionHandoffs } from "../data/storage";
import { fitnessOrigin, session } from "./AccountProvider";
import { runDeletionHandoff } from "./deletion-handoff";
import type { DeletionHandoff } from "./deletion-handoff";
import { deviceCleanup } from "./device-cleanup";
import {
  beforeSignIn,
  finishDeviceCleanup,
  forgetDeviceAccount,
  keepAccountData,
  noCleanupRequest,
  openSavedSignIn,
  SignOutNotStarted,
  signOutAndForget,
} from "./sign-out";
import type { Sync } from "./AccountProvider";

export function openAssistantSetup(owner: string) {
  const url = new URL("/setup-assistant", fitnessOrigin);
  url.searchParams.set("owner", owner);
  return openBrowserAsync(url.href);
}

const cleanup = deviceCleanup(session);

/** Signed out, including while an unfinished sign-out keeps the account closed. */
const signedOut = () => {
  const { status } = session.getState();
  return status === "signedOut" || status === "signOutUnfinished";
};

/** Signs out and deletes the account's data; says so and returns false when signing out couldn't start. */
export async function signOutAndClearAccount(owner: string, sync: Sync) {
  try {
    return await signOutAndForget(session, owner, cleanup, cleanupRequests, sync.stop);
  } catch (error) {
    if (!(error instanceof SignOutNotStarted)) throw error;
    Alert.alert("Sign-out didn't start", error.message);
    return false;
  }
}

let opening: Promise<void> | null = null;
/**
 * Opens the saved sign-in at launch, after finishing a sign-out that iOS
 * ended before it deleted the account's data. One call runs at a time.
 */
export function openSavedAccount() {
  opening ??= openSavedSignIn(session, cleanupRequests, cleanup).finally(() => {
    opening = null;
  });
  return opening;
}

/** Signs in, once no earlier sign-out's request could end the new sign-in at the next launch. */
export async function signIn() {
  beforeSignIn(cleanupRequests);
  await session.signIn();
}

/** Whether no sign-out left a request for `owner`, so the account opens at once. */
export function accountDataClear(owner: string) {
  return noCleanupRequest(owner, cleanupRequests);
}

/** Whether `owner`'s account can open, after deleting data a failed sign-out left for it. */
export function keepOpenedAccount(owner: string) {
  return keepAccountData(owner, cleanupRequests, cleanup);
}

/** Tries again to delete the data a sign-out left, while signed out. */
export function retryDeviceCleanup() {
  if (!signedOut()) return Promise.resolve(false);
  const generation = session.generation();
  const current = () => session.generation() === generation && signedOut();
  return finishDeviceCleanup(
    cleanupRequests,
    // A sign-in that started meanwhile stops the retry before its next step.
    { ...cleanup, active: current },
    () => current() && session.getState().status === "signedOut",
  );
}

function forgetSignedOutAccount(owner: string) {
  const generation = session.generation();
  return forgetDeviceAccount(owner, {
    ...cleanup,
    clearWidget: () =>
      session.generation() === generation && signedOut() ? cleanup.clearWidget() : Promise.resolve("failed"),
  });
}

export async function clearSignedOutCopy(handoff: DeletionHandoff) {
  if (!signedOut()) throw new Error("Sign out before clearing this iPhone's offline copy.");
  await forgetSignedOutAccount(handoff.owner);
  deletionHandoffs.remove(handoff);
}

/** Accepts a completion only from the browser flow opened by this request. */
export async function openAccountDeletion(owner: string, sync?: Sync) {
  if (applicationId !== "build.bent.fitness" && applicationId !== "build.bent.fitness.dev")
    throw new Error("The account deletion return link is unavailable in this build.");
  const generation = session.generation();
  const scheme = applicationId;
  const redirect = `${scheme}://account-deleted`;
  await runDeletionHandoff(owner, {
    store: deletionHandoffs,
    newState: () => Array.from(getRandomBytes(24), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    confirm: async ({ state }) => {
      const url = new URL("/delete-account", fitnessOrigin);
      url.search = new URLSearchParams({ owner, scheme, state }).toString();
      const result = await openAuthSessionAsync(url.href, redirect);
      if (result.type !== "success") return false;
      const callback = new URL(result.url);
      return (
        callback.protocol === `${scheme}:` &&
        callback.host === "account-deleted" &&
        callback.searchParams.get("state") === state
      );
    },
    clear: async () => {
      const current = session.getState();
      if (sync && generation === session.generation() && current.status === "signedIn" && current.owner === owner)
        return signOutAndClearAccount(owner, sync);
      if (!signedOut()) return false;
      sync?.stop();
      return forgetSignedOutAccount(owner);
    },
  });
}
