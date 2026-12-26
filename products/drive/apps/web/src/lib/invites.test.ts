import assert from "node:assert/strict";
import test from "node:test";

import {
  createInviteInputSchema,
  describeGithubAccount,
  inviteIdSchema,
} from "./invites";

void test("invite input normalizes a GitHub username and coerces expiry days", () => {
  const parsed = createInviteInputSchema.parse({
    githubAccount: "  @Octo-Cat ",
    expiresInDays: "14",
  });

  assert.deepEqual(parsed, { githubAccount: "octo-cat", expiresInDays: 14 });
});

void test("invite input rejects invalid GitHub usernames and excessive expiry", () => {
  assert.equal(
    createInviteInputSchema.safeParse({
      githubAccount: "not--a-user",
      expiresInDays: 14,
    }).success,
    false,
  );
  assert.equal(
    createInviteInputSchema.safeParse({
      githubAccount: "octocat",
      expiresInDays: 366,
    }).success,
    false,
  );
});

void test("invite identifiers must be UUIDs", () => {
  assert.equal(inviteIdSchema.safeParse("not-a-uuid").success, false);
  assert.equal(
    inviteIdSchema.safeParse("df35e5f0-e837-4e98-9f82-87c2a9b5c2f4").success,
    true,
  );
});

void test("invites accept GitHub account IDs", () => {
  assert.equal(
    createInviteInputSchema.parse({ githubAccount: "101", expiresInDays: 14 })
      .githubAccount,
    "101",
  );
  assert.equal(describeGithubAccount("101"), "GitHub ID 101");
  assert.equal(describeGithubAccount("octo-cat"), "@octo-cat");
});

void test("invites without a GitHub account get a fallback label", () => {
  assert.equal(describeGithubAccount(null), "Unknown");
  assert.equal(describeGithubAccount(null, "This person"), "This person");
});
