import { createServerFn } from "@tanstack/react-start";
import { IllustrationReport } from "@bent/fitness-contracts/reports";
import { requireOwner } from "./auth";
import {
  ReportRuleError,
  saveIllustrationReport,
} from "./illustration-reports";

// Exercise guides import this module, so it holds only server functions.

/**
 * Reports that an exercise illustration looks wrong. A refused report
 * returns its message.
 */
export const reportIllustration = createServerFn({ method: "POST" })
  .validator(IllustrationReport)
  .handler(async ({ data }) => {
    const owner = await requireOwner();
    try {
      return {
        ...(await saveIllustrationReport(owner, data)),
        error: null,
      };
    } catch (error) {
      if (error instanceof ReportRuleError)
        return { status: null, error: error.message };
      throw error;
    }
  });
