import { z } from "zod";

import { isGithubUserId, normalizeGithubUsername } from "./access";

const githubAccountSchema = z
  .string()
  .trim()
  .transform(normalizeGithubUsername)
  .pipe(
    z
      .string()
      .min(1)
      .max(39)
      .regex(/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/)
      .refine(
        (account) => !account.includes("--"),
        "GitHub usernames cannot contain --.",
      ),
  );

export const createInviteInputSchema = z.object({
  /** A GitHub username, or a GitHub account ID when it is all digits. */
  githubAccount: githubAccountSchema,
  expiresInDays: z.coerce.number().int().min(1).max(365),
});

export const inviteIdSchema = z.string().uuid();
export const memberIdSchema = z.string().uuid();

/** Shows an account ID as an ID and a username with its @. */
export function describeGithubAccount(
  account: string | null,
  fallback = "Unknown",
): string {
  if (account === null) {
    return fallback;
  }
  return isGithubUserId(account) ? `GitHub ID ${account}` : `@${account}`;
}
