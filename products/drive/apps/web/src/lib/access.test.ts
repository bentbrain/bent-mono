import assert from "node:assert/strict";
import test from "node:test";

import { includesGithubAccount, parseGithubAccounts } from "./access";

void test("lists separate GitHub account IDs from usernames", () => {
  assert.deepEqual(parseGithubAccounts(" @Octo-Cat, 101,, 7up "), {
    ids: ["101"],
    usernames: ["octo-cat", "7up"],
  });
  assert.deepEqual(parseGithubAccounts(""), { ids: [], usernames: [] });
});

void test("account IDs and usernames never match each other", () => {
  const accounts = { ids: ["101"], usernames: ["octo-cat"] };
  assert.equal(includesGithubAccount(accounts, "101", [null]), true);
  assert.equal(includesGithubAccount(accounts, "102", ["octo-cat"]), true);
  assert.equal(includesGithubAccount(accounts, "102", ["101"]), false);
  assert.equal(includesGithubAccount(accounts, null, [null]), false);
});
