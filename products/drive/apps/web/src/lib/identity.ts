import { randomUUID } from "node:crypto";

import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { Data, Effect } from "effect";

import { isGithubUserId, normalizeGithubUsername } from "./access";
import { AppConfigService, reveal } from "./config";
import { fingerprint } from "./crypto";
import { authorizeGithubIdentity } from "./db/store";

class ClerkIdentityUnavailableError extends Data.TaggedError(
  "ClerkIdentityUnavailableError",
)<{
  message: string;
}> {}

class GithubIdentityRequiredError extends Data.TaggedError(
  "GithubIdentityRequiredError",
)<{
  message: string;
}> {}

class AdminAccessDeniedError extends Data.TaggedError(
  "AdminAccessDeniedError",
)<{
  message: string;
}> {}

interface ClerkIdentity {
  clerkUserId: string;
  githubUserId: string;
  githubUsername: string;
  githubAccountFingerprint: string;
}

interface ExternalAccountIdentity {
  provider: string;
  providerUserId: string;
  username: string | null;
  verification: { status: string } | null;
}

/**
 * Returns the one verified GitHub account that identifies a person, or null
 * when there is none, more than one, or an account without its GitHub ID.
 */
export function verifiedGithubAccount(
  accounts: readonly ExternalAccountIdentity[],
): { id: string; username: string } | null {
  const [account, ...others] = accounts.filter(
    ({ provider, verification }) =>
      (provider === "github" || provider === "oauth_github") &&
      verification?.status === "verified",
  );
  if (
    !account?.username ||
    others.length > 0 ||
    !isGithubUserId(account.providerUserId)
  ) {
    return null;
  }
  return {
    id: account.providerUserId,
    username: normalizeGithubUsername(account.username),
  };
}

export const getClerkIdentity = (protectedUserId?: string) =>
  Effect.gen(function* () {
    const user = yield* Effect.tryPromise({
      try: async () => {
        if (!protectedUserId) {
          return await currentUser();
        }
        const client = await clerkClient();
        return await client.users.getUser(protectedUserId);
      },
      catch: (cause) =>
        new ClerkIdentityUnavailableError({
          message:
            cause instanceof Error
              ? cause.message
              : "Could not read the Clerk session.",
        }),
    });
    if (!user) {
      return yield* Effect.fail(
        new ClerkIdentityUnavailableError({ message: "Sign in to continue." }),
      );
    }
    const githubAccount = verifiedGithubAccount(user.externalAccounts);
    if (!githubAccount) {
      yield* Effect.logWarning("identity.clerk.github_required").pipe(
        Effect.annotateLogs({
          clerkUserId: user.id,
          externalAccountProviders: user.externalAccounts
            .map((account) => account.provider)
            .join(","),
        }),
      );
      return yield* Effect.fail(
        new GithubIdentityRequiredError({
          message: "Exactly one verified GitHub account is required.",
        }),
      );
    }
    const config = yield* AppConfigService;
    return {
      clerkUserId: user.id,
      githubUserId: githubAccount.id,
      githubUsername: githubAccount.username,
      githubAccountFingerprint: fingerprint(
        "github-account",
        githubAccount.id,
        reveal(config.tokenEncryptionKey),
      ),
    } satisfies ClerkIdentity;
  }).pipe(
    Effect.tap((identity) =>
      Effect.logInfo("identity.clerk.verified").pipe(
        Effect.annotateLogs({
          clerkUserId: identity.clerkUserId,
          githubAccountFingerprint: identity.githubAccountFingerprint,
        }),
      ),
    ),
    Effect.withSpan("identity.clerk.get"),
  );

export const requireAdminIdentity = Effect.gen(function* () {
  const identity = yield* getClerkIdentity();
  const config = yield* AppConfigService;
  // Resolving the account also binds a username in the settings to the GitHub
  // account ID that first uses it.
  const authorization = yield* authorizeGithubIdentity(
    randomUUID(),
    identity,
    config.accessPolicy,
    { adminOnly: true },
  );
  if (authorization.status !== "authorized") {
    return yield* Effect.fail(
      new AdminAccessDeniedError({
        message: "This account is not an administrator.",
      }),
    );
  }
  return identity;
}).pipe(Effect.withSpan("identity.admin.require"));
