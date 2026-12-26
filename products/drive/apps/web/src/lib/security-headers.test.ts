import assert from "node:assert/strict";
import test from "node:test";

import { securityHeaders } from "./security-headers";

function policyFor(publishableKey: string | undefined): Map<string, string[]> {
  const value =
    securityHeaders(publishableKey).find(
      ({ key }) => key === "Content-Security-Policy",
    )?.value ?? "";
  return new Map(
    value.split("; ").map((directive) => {
      const [name = "", ...sources] = directive.split(" ");
      return [name, sources];
    }),
  );
}

void test("scripts load from this site and the configured Clerk host", () => {
  const host = "clerk.drive.example.test";
  const policy = policyFor(
    `pk_live_${Buffer.from(`${host}$`).toString("base64")}`,
  );
  assert.ok(policy.get("script-src")?.includes(`https://${host}`));
  assert.ok(policy.get("connect-src")?.includes(`https://${host}`));
  assert.equal(policy.get("script-src")?.includes("'unsafe-eval'"), false);
  assert.deepEqual(policy.get("frame-ancestors"), ["'none'"]);
  assert.deepEqual(policy.get("object-src"), ["'none'"]);
  assert.deepEqual(policy.get("base-uri"), ["'none'"]);
});

void test("an unreadable Clerk key adds no source", () => {
  for (const key of [
    undefined,
    "",
    "pk_live_",
    `pk_live_${Buffer.from("example.test; script-src *$").toString("base64")}`,
  ]) {
    assert.deepEqual(policyFor(key), policyFor(undefined));
  }
});
