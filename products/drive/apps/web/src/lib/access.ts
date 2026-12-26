export interface GithubAccounts {
  ids: readonly string[];
  usernames: readonly string[];
}

/** The people Drive's protected settings name directly. */
export interface AccessPolicy {
  admins: GithubAccounts;
  allowed: GithubAccounts;
}

const githubUserIdPattern = /^\d+$/;

/** An entry made only of digits is a GitHub account ID, never a username. */
export function isGithubUserId(value: string): boolean {
  return githubUserIdPattern.test(value);
}

export function normalizeGithubUsername(username: string): string {
  return username.trim().replace(/^@/, "").toLowerCase();
}

/** Reads a comma-separated list of GitHub account IDs and usernames. */
export function parseGithubAccounts(value: string): GithubAccounts {
  const entries = value
    .split(",")
    .map((entry) => normalizeGithubUsername(entry))
    .filter((entry) => entry.length > 0);
  return {
    ids: entries.filter((entry) => isGithubUserId(entry)),
    usernames: entries.filter((entry) => !isGithubUserId(entry)),
  };
}

/**
 * `usernames` must contain only names that belong to `githubUserId`. A name
 * bound to another account ID does not match.
 */
export function includesGithubAccount(
  accounts: GithubAccounts,
  githubUserId: string | null,
  usernames: readonly (string | null)[],
): boolean {
  return (
    (githubUserId !== null && accounts.ids.includes(githubUserId)) ||
    accounts.usernames.some((username) => usernames.includes(username))
  );
}
