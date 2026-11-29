import { createServerFn } from "@tanstack/react-start";
import { localDate, settingsId } from "@bent/fitness-contracts/domain";
import { planChanges, reviewPlan } from "@bent/fitness-contracts/proposal";
import { requireOwner } from "./auth";
import {
  PageOutdated,
  pageDecision,
  pageLoad,
  requireCurrentPage,
} from "./contract";
import {
  ProposalReviewStale,
  StoreRuleError,
  decideProposal,
  loadRecords,
  pendingProposal,
} from "./store";

// The Plan proposal screen imports this module, so it holds only server
// functions.

/**
 * The pending plan proposal with its checks and the other settings it
 * changes, all from one read of the settings, and that read's revision.
 * Accepting sends the revision back, so it applies only to the settings
 * the owner reviewed.
 */
export const planProposal = createServerFn({ method: "GET" })
  .validator(pageLoad)
  .handler(async ({ data }) => {
    // An older page could leave out exercises it doesn't know.
    requireCurrentPage(data?.contract);
    const owner = await requireOwner();
    const proposal = await pendingProposal(owner);
    if (!proposal) return { proposal: null, review: null };
    const records = await loadRecords(owner);
    const record = records.find((r) => r.id === settingsId);
    if (record?.data.kind !== "settings") return { proposal, review: null };
    const settings = record.data;
    const check = reviewPlan(
      settings,
      proposal.plan,
      localDate(settings.timezone),
      records,
      { stored: true },
    );
    return {
      proposal,
      review: {
        revision: record.revision,
        ok: check.ok,
        errors: check.ok ? [] : check.errors,
        warnings: check.warnings,
        changes: planChanges(settings, proposal.plan),
      },
    };
  });

/**
 * Accepts or dismisses a pending proposal. Record rule failures return their
 * message; `stale` means the settings changed after the review loaded.
 */
export const decidePlanProposal = createServerFn({ method: "POST" })
  .validator(pageDecision)
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    try {
      requireCurrentPage(data.contract);
      const decided = await decideProposal(
        owner,
        data.id,
        data.decision === "accepted"
          ? { status: "accepted", reviewedRevision: data.reviewedRevision }
          : { status: "dismissed" },
      );
      return { status: decided.status, error: null, stale: false };
    } catch (error) {
      if (error instanceof PageOutdated)
        return { status: null, error: error.message, stale: false };
      if (error instanceof StoreRuleError)
        return {
          status: null,
          error: error.message,
          stale: error instanceof ProposalReviewStale,
        };
      throw error;
    }
  });
