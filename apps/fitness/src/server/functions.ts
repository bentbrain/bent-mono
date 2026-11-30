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
  assistantEndpoint,
  configurationReady,
  publicEndpoint,
  planScopeEnabled,
} from "./config";
/**
 * Whether account services are configured, and whether assistants can
 * connect to a public endpoint and sign in with plan access, so the
 * welcome page offers assistant setup.
 */
export const readiness = createServerFn({ method: "GET" }).handler(() => {
  const endpoint = assistantEndpoint();
  return {
    ready: configurationReady(),
    // The invitation names hosted chat apps, which reach public endpoints.
    assistantPlans:
      planScopeEnabled() && endpoint !== null && publicEndpoint(endpoint),
  };
});
/**
 * The owner's records and the records contract Fitness stores, which the
 * page uses to offer only exercises Fitness can save.
 */
export const load = createServerFn({ method: "GET" })
  .validator(pageLoad)
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    const served = await forPage(() =>
      loadServed(owner, pageContract(data?.contract)),
    );
    return { owner, ...served };
  });
export const save = createServerFn({ method: "POST" })
  .validator(pageSave)
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    requireQueuedFor(owner, data.owner);
    return forPage(() =>
      saveRecord(owner, data.request, pageContract(data.contract)),
    );
  });
