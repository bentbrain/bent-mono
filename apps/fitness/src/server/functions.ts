import { redirect } from "@tanstack/react-router";
import { hasPendingDeletion } from "./account-deletion";
import { createServerFn } from "@tanstack/react-start";
import { mutationSchema } from "@bent/fitness-contracts/domain";
import { requireOwner } from "./auth";
import { loadRecords, saveRecord } from "./store";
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

export const load = createServerFn({ method: "GET" }).handler(async () => {
  const owner = await requireRecordOwner();
  return { owner, records: await loadRecords(owner) };
});
export const save = createServerFn({ method: "POST" })
  .validator(mutationSchema)
  .handler(async ({ data }) => saveRecord(await requireRecordOwner(), data));
