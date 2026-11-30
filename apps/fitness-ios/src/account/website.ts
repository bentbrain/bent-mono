import { applicationId } from "expo-application";
import { getRandomBytes } from "expo-crypto";
import { Image } from "expo-image";
import { openAuthSessionAsync, openBrowserAsync } from "expo-web-browser";
import { forgetAccount } from "../data/storage";
import { widget } from "../data/widget";
import { clearPickerCopies } from "../screens/settings/pickerFiles";
import { fitnessOrigin, session } from "./AccountProvider";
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

export function signOutAndClearAccount(owner: string, sync: Sync) {
  sync.stop();
  return session.signOut(async () => {
    await removeLocalCopy(owner);
    if ((await widget.signOut(session.generation())) === "failed")
      throw new Error("The widget still shows this account.");
  });
}

/** Accepts a completion only from the browser flow opened by this request. */
export async function openAccountDeletion(owner: string, sync: Sync) {
  if (applicationId !== "build.bent.fitness" && applicationId !== "build.bent.fitness.dev")
    throw new Error("The account deletion return link is unavailable in this build.");
  const generation = session.generation();
  const redirect = `${applicationId}://account-deleted`;
  const state = Array.from(getRandomBytes(24), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const url = new URL("/delete-account", fitnessOrigin);
  url.search = new URLSearchParams({ owner, scheme: applicationId, state }).toString();
  const result = await openAuthSessionAsync(url.href, redirect);
  if (result.type !== "success") return;
  const callback = new URL(result.url);
  if (
    callback.protocol !== `${applicationId}:` ||
    callback.host !== "account-deleted" ||
    callback.searchParams.get("state") !== state
  )
    return;
  if (generation === session.generation()) await signOutAndClearAccount(owner, sync);
  else {
    // The old sign-in may have expired as soon as Clerk removed it.
    sync.stop();
    if (session.getState().status === "signedOut") await removeLocalCopy(owner);
    else forgetAccount(owner);
  }
}
