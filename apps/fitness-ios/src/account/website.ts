import { applicationId } from "expo-application";
import { getRandomBytes } from "expo-crypto";
import { Image } from "expo-image";
import { openAuthSessionAsync, openBrowserAsync } from "expo-web-browser";
import { deletionHandoffs, forgetAccount } from "../data/storage";
import { widget } from "../data/widget";
import { clearPickerCopies } from "../screens/settings/pickerFiles";
import { fitnessOrigin, session } from "./AccountProvider";
import { clearDeletionCopy, runDeletionHandoff } from "./deletion-handoff";
import type { DeletionHandoff } from "./deletion-handoff";
import type { Sync } from "./AccountProvider";

export function openAssistantSetup(owner: string) {
  const url = new URL("/setup-assistant", fitnessOrigin);
  url.searchParams.set("owner", owner);
  return openBrowserAsync(url.href);
}

async function removeLocalCopy(owner: string) {
  forgetAccount(owner);
  clearPickerCopies();
  await Promise.all([Image.clearMemoryCache(), Image.clearDiskCache()]);
}

function clearPhone(owner: string) {
  return clearDeletionCopy(
    () => removeLocalCopy(owner),
    () => widget.signOut(session.generation()),
  );
}

export async function signOutAndClearAccount(owner: string, sync: Sync) {
  sync.stop();
  let cleared = false;
  await session.signOut(async () => {
    cleared = await clearPhone(owner);
  });
  return cleared;
}

export async function clearSignedOutCopy(handoff: DeletionHandoff) {
  if (session.getState().status !== "signedOut")
    throw new Error("Sign out before clearing this iPhone's offline copy.");
  await clearPhone(handoff.owner);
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
      if (current.status !== "signedOut") return false;
      sync?.stop();
      return clearPhone(owner);
    },
  });
}
