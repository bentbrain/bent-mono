import { createServerFn } from "@tanstack/react-start";
import { localDate, settingsId } from "@bent/fitness-contracts/domain";
import { planChanges, reviewPlan } from "@bent/fitness-contracts/proposal";
import { requireOwner } from "./auth";
import {
  PageOutdated,
  forPage,
  pageContract,
  pageDecision,
  proposalPageLoad,
} from "./contract";
import {
  ProposalReviewStale,
  StoreRuleError,
  decideProposal,
  proposalServed,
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
  .validator(proposalPageLoad)
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    // An older page could leave out exercises it doesn't know.
    const { proposal, records } = await forPage(() =>
      proposalServed(
        owner,
        pageContract(data?.contract),
        data?.proposalVersion,
      ),
    );
    if (!proposal) return { proposal: null, review: null };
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
        accepted: check.ok ? check.settings : undefined,
        changes: planChanges(
          settings,
          proposal.plan,
          check.ok ? check.settings : undefined,
        ),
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
      const decided = await forPage(() =>
        decideProposal(
          owner,
          data.id,
          data.decision === "accepted"
            ? { status: "accepted", reviewedRevision: data.reviewedRevision }
            : { status: "dismissed" },
          pageContract(data.contract),
          data.proposalVersion,
        ),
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
