import assert from "node:assert/strict";
import test from "node:test";

import { fingerprint, open, pkceChallenge, seal, verifyPkce } from "./crypto";

const key = Buffer.alloc(32, 7).toString("base64url");

void test("sealed values round-trip and do not expose plaintext", () => {
  const encrypted = seal("refresh-token", key);
  assert.equal(encrypted.includes("refresh-token"), false);
  assert.equal(open(encrypted, key), "refresh-token");
});

void test("sealed values reject authenticated-ciphertext tampering", () => {
  const encrypted = seal("refresh-token", key);
  const parts = encrypted.split(".");
  const ciphertext = parts.at(2);
  assert.notEqual(ciphertext, undefined);
  const replacement = ciphertext?.startsWith("A") ? "B" : "A";
  parts[2] = `${replacement}${ciphertext?.slice(1)}`;
  assert.throws(() => open(parts.join("."), key));
});

void test("sealed values require a full-length IV and tag", () => {
  const [iv = "", tag = "", ciphertext = ""] = seal("token", key).split(".");
  const shorten = (part: string) =>
    Buffer.from(part, "base64url").subarray(0, 4).toString("base64url");
  assert.throws(
    () => open([iv, shorten(tag), ciphertext].join("."), key),
    /invalid format/,
  );
  assert.throws(
    () => open([shorten(iv), tag, ciphertext].join("."), key),
    /invalid format/,
  );
});

void test("sealed values open only for the purpose they were sealed for", () => {
  const sealed = seal("token", key, "first");
  assert.equal(open(sealed, key, "first"), "token");
  assert.throws(() => open(sealed, key, "second"));
  assert.throws(() => open(sealed, key));
});

void test("fingerprints depend on the key and the kind of value", () => {
  const otherKey = Buffer.alloc(32, 8).toString("base64url");
  const value = fingerprint("vehicle", "101", key);
  assert.match(value, /^[\w-]{16}$/);
  assert.equal(fingerprint("vehicle", "101", key), value);
  assert.notEqual(fingerprint("vehicle", "101", otherKey), value);
  assert.notEqual(fingerprint("github-account", "101", key), value);
});

void test("PKCE accepts only the matching verifier", () => {
  const verifier = "a-secure-verifier-with-more-than-forty-three-characters";
  const challenge = pkceChallenge(verifier);
  assert.equal(verifyPkce(verifier, challenge), true);
  assert.equal(verifyPkce(`${verifier}-wrong`, challenge), false);
});
