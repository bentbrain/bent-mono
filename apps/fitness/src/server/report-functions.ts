import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { IllustrationReport } from "@bent/fitness-contracts/reports";
import { requireOwner } from "./auth";
import { ReportRuleError, saveWebsiteReport } from "./illustration-reports";

// Exercise guides import this module, so it holds only server functions.

/**
 * Reports that an exercise illustration looks wrong. `owner` is the account
 * the page showed when the person sent it: a report waiting behind another
 * is refused if a different account has signed in since. A refused report
 * returns its message.
 */
export const reportIllustration = createServerFn({ method: "POST" })
  .validator(z.strictObject({ owner: z.string(), report: IllustrationReport }))
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    try {
      return {
        ...(await saveWebsiteReport(owner, data.owner, data.report)),
        error: null,
      };
    } catch (error) {
      if (error instanceof ReportRuleError)
        return { status: null, error: error.message };
      throw error;
    }
  });
