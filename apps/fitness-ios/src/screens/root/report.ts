import { reportCopy, reportQueue } from "@bent/fitness-contracts/reports";
import { SessionExpired } from "../../account/session";
import { ApiError, SignedOutError } from "../../data/api";
import { OfflineError } from "../../data/sync-engine";

/** Reports of one sheet go one at a time, so the latest is saved last. */
export const sendReport = reportQueue();

/** What the report sheet says when a report didn't send. */
export function reportFailure(error: unknown) {
  if (error instanceof OfflineError) return reportCopy.offline;
  if (error instanceof SignedOutError || error instanceof SessionExpired) return reportCopy.signInChanged;
  // Fitness's refusals and sign-in messages are safe to show.
  if (error instanceof ApiError) return error.message;
  return reportCopy.failed;
}
