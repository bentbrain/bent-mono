import assert from "node:assert/strict";
import test from "node:test";

import { KeyRing, pkceChallenge, verifyPkce } from "./crypto";

const encodedKey = Buffer.alloc(32, 7).toString("base64url");
const nextEncodedKey = Buffer.alloc(32, 8).toString("base64url");
const keys = new KeyRing(encodedKey);
const purpose = "tesla-refresh-token";
const context = ["connection", "member"];

function replacePart(
  value: string,
  index: number,
  change: (part: string) => string,
): string {
  return value
    .split(".")
    .map((part, position) => (position === index ? change(part) : part))
    .join(".");
}

void test("sealed values round-trip and do not expose plaintext", () => {
  const sealed = keys.seal(purpose, context, "refresh-token");
  assert.equal(sealed.includes("refresh-token"), false);
  assert.equal(keys.open(purpose, context, sealed), "refresh-token");
});

void test("sealed values open only for their purpose and record", () => {
  const sealed = keys.seal(purpose, context, "refresh-token");
  assert.throws(() => keys.open("tesla-access-token", context, sealed));
  assert.throws(() => keys.open(purpose, ["connection", "other"], sealed));
  assert.throws(() => keys.open(purpose, ["connectionmember"], sealed));
});

void test("changed, shortened and older sealed values are refused", () => {
  const sealed = keys.seal(purpose, context, "refresh-token");
  const shorten = (part: string) =>
    Buffer.from(part, "base64url").subarray(0, 4).toString("base64url");
  const flip = (part: string) =>
    `${part.startsWith("A") ? "B" : "A"}${part.slice(1)}`;
  for (const value of [
    replacePart(sealed, 4, flip),
    replacePart(sealed, 3, flip),
    replacePart(sealed, 3, shorten),
    replacePart(sealed, 2, shorten),
    replacePart(sealed, 1, flip),
    replacePart(sealed, 0, () => "v1"),
    sealed.split(".").slice(2).join("."),
    "",
  ]) {
    assert.throws(() => keys.open(purpose, context, value));
  }
});

void test("signatures cover the purpose and every field", () => {
  const signature = keys.sign("session-access-token", ["token", 1, 2]);
  const isValid = (fields: (string | number)[]) =>
    keys.verify("session-access-token", fields, signature);
  assert.equal(isValid(["token", 1, 2]), true);
  assert.equal(isValid(["token", 1, 3]), false);
  assert.equal(isValid(["token", 12]), false);
  assert.equal(
    keys.verify("session-refresh-token", ["token", 1, 2], signature),
    false,
  );
  assert.equal(keys.verify("session-access-token", ["token"], null), false);
  assert.equal(keys.verify("session-access-token", ["token"], "v2"), false);
});

void test("a replaced key still opens and verifies older values", () => {
  const sealed = keys.seal(purpose, context, "refresh-token");
  const signature = keys.sign("session-refresh-token", context);

  const rotated = new KeyRing(nextEncodedKey, [encodedKey]);
  assert.equal(rotated.open(purpose, context, sealed), "refresh-token");
  assert.equal(
    rotated.verify("session-refresh-token", context, signature),
    true,
  );

  const retired = new KeyRing(nextEncodedKey);
  assert.throws(() => retired.open(purpose, context, sealed), /unknown key/);
  assert.equal(
    retired.verify("session-refresh-token", context, signature),
    false,
  );
  assert.equal(
    retired.open(purpose, context, rotated.seal(purpose, context, "new")),
    "new",
  );
});

void test("keys must be 32 bytes and stay out of serialized output", () => {
  assert.throws(() => new KeyRing("short"), /32-byte/);
  assert.equal(JSON.stringify(keys), "{}");
});

void test("fingerprints depend on the key and the kind of value", () => {
  const value = keys.fingerprint("vehicle", "101");
  assert.match(value, /^[\w-]{16}$/);
  assert.equal(keys.fingerprint("vehicle", "101"), value);
  assert.notEqual(
    new KeyRing(nextEncodedKey).fingerprint("vehicle", "101"),
    value,
  );
  assert.notEqual(keys.fingerprint("github-account", "101"), value);
});

void test("PKCE accepts only the matching verifier", () => {
  const verifier = "a-secure-verifier-with-more-than-forty-three-characters";
  const challenge = pkceChallenge(verifier);
  assert.equal(verifyPkce(verifier, challenge), true);
  assert.equal(verifyPkce(`${verifier}-wrong`, challenge), false);
});
