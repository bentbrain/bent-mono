import assert from "node:assert/strict";
import test from "node:test";

import { verifiedGithubAccount } from "./identity";

const github = {
  provider: "oauth_github",
  providerUserId: "101",
  username: "Octo-Cat",
  verification: { status: "verified" },
};

void test("one verified GitHub account identifies a person", () => {
  const expected = { id: "101", username: "octo-cat" };
  assert.deepEqual(verifiedGithubAccount([github]), expected);
  assert.deepEqual(
    verifiedGithubAccount([
      { ...github, provider: "github" },
      { ...github, provider: "oauth_google" },
      { ...github, providerUserId: "102", verification: null },
    ]),
    expected,
  );
});

void test("ambiguous and incomplete GitHub accounts are refused", () => {
  for (const accounts of [
    [],
    [{ ...github, provider: "oauth_google" }],
    [{ ...github, verification: { status: "unverified" } }],
    [{ ...github, verification: null }],
    [{ ...github, username: null }],
    [{ ...github, username: "" }],
    [{ ...github, providerUserId: "" }],
    [{ ...github, providerUserId: "octo-cat" }],
    [github, { ...github, providerUserId: "102" }],
  ]) {
    assert.equal(verifiedGithubAccount(accounts), null);
  }
});
