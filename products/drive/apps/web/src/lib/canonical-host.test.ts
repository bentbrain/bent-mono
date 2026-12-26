import assert from "node:assert/strict";
import test from "node:test";

import { canonicalPageUrl } from "./canonical-host";

const appUrl = "https://drive.example.test";
const redirectFor = (url: string, method = "GET") =>
  canonicalPageUrl(
    new Request(url, { method, headers: { host: new URL(url).host } }),
    appUrl,
  )?.href;

void test("session pages move to the canonical host with their query", () => {
  assert.equal(
    redirectFor(
      "https://tesla.example.test/auth/tesla/callback?code=one&state=two",
    ),
    "https://drive.example.test/auth/tesla/callback?code=one&state=two",
  );
  for (const path of [
    "/admin/invites",
    "/commands",
    "/connections",
    "/oauth/authorize",
    "/sign-in",
  ]) {
    assert.equal(
      redirectFor(`https://tesla.example.test${path}`),
      `${appUrl}${path}`,
    );
  }
});

void test("other requests stay on the host they reached", () => {
  assert.equal(
    redirectFor(`${appUrl}/auth/tesla/callback?code=one`),
    undefined,
  );
  assert.equal(
    redirectFor("https://tesla.example.test/oauth/authorize", "POST"),
    undefined,
  );
  for (const path of [
    "/",
    "/docs",
    "/mcp",
    "/api/health",
    "/oauth/token",
    "/administrator",
    "/.well-known/appspecific/com.tesla.3p.public-key.pem",
  ]) {
    assert.equal(redirectFor(`https://tesla.example.test${path}`), undefined);
  }
});
