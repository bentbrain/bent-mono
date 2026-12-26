import assert from "node:assert/strict";
import test from "node:test";

import { KeyRing } from "../crypto";

import { commandGrantOf, openCommandGrant, sealCommandGrant } from "./grant";

const keys = new KeyRing(Buffer.alloc(32, 9).toString("base64url"));
const nowEpoch = 1_800_000_000;
const grant = commandGrantOf(
  {
    clientId: "client",
    userId: "user",
    userGeneration: 1,
    connectionId: "connection",
    connectionGeneration: 2,
    resource: "https://drive.example.test/mcp",
    scopes: "tesla.read tesla.climate",
    familyId: "family",
    expiresAtEpoch: nowEpoch + 600,
    sessionExpiresAtEpoch: nowEpoch + 86_400,
  },
  nowEpoch,
);

void test("command grants open for five minutes with Drive's key only", () => {
  const sealed = sealCommandGrant(grant, keys);
  assert.deepEqual(openCommandGrant(sealed, keys, nowEpoch + 299), grant);
  assert.equal(openCommandGrant(sealed, keys, nowEpoch + 300), null);
  const otherKeys = new KeyRing(Buffer.alloc(32, 8).toString("base64url"));
  assert.equal(openCommandGrant(sealed, otherKeys, nowEpoch), null);
});

void test("other sealed values are not command grants", () => {
  const text = JSON.stringify(grant);
  for (const value of [
    "",
    "grant",
    keys.seal("consent-ticket", [], text),
    keys.seal("command-grant", [], "{}"),
    keys.seal("command-grant", [], "text"),
  ]) {
    assert.equal(openCommandGrant(value, keys, nowEpoch), null);
  }
});
