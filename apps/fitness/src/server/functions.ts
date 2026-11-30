import { redirect } from "@tanstack/react-router";
import { hasPendingDeletion } from "./account-deletion";
import { createServerFn } from "@tanstack/react-start";
import { requireOwner } from "./auth";
import {
  forPage,
  pageContract,
  pageLoad,
  pageSave,
  requireQueuedFor,
} from "./contract";
import { loadServed, saveRecord } from "./store";
import {
  accountServicesConfigured,
  assistantSetupEndpoint,
  configurationReady,
  publicSignupEnabled,
  testFlightInvite,
} from "./config";
/**
 * Whether account services are configured, and whether assistants can
 * connect to a public endpoint and sign in with plan access, so the
 * welcome page offers assistant setup.
 */
export const readiness = createServerFn({ method: "GET" }).handler(() => {
  return {
    ready: configurationReady(),
    accountServices: accountServicesConfigured(),
    assistantEndpoint: assistantSetupEndpoint(),
    publicSignup: publicSignupEnabled(),
    betaOpen: testFlightInvite() !== null,
  };
});

async function requireRecordOwner() {
  const owner = await requireOwner();
  if (await hasPendingDeletion(owner))
    throw redirect({ to: "/delete-account" });
  return owner;
}

/**
 * The owner's records and the records contract Fitness stores, which the
 * page uses to offer only exercises Fitness can save.
 */
export const load = createServerFn({ method: "GET" })
  .validator(pageLoad)
  .handler(async ({ data }) => {
    const owner = await requireRecordOwner();
    const served = await forPage(() =>
      loadServed(owner, pageContract(data?.contract)),
    );
    return { owner, ...served };
  });
export const save = createServerFn({ method: "POST" })
  .validator(pageSave)
  .handler(async ({ data }) => {
    const owner = await requireRecordOwner();
    requireQueuedFor(owner, data.owner);
    return forPage(() =>
      saveRecord(owner, data.request, pageContract(data.contract)),
    );
  });
