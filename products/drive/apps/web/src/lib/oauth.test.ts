import assert from "node:assert/strict";
import test from "node:test";

import { Redacted } from "effect";

import { KeyRing } from "./crypto";
import {
  buildTeslaAuthorizationUrl,
  consentCsrfToken,
  createBrowserBinding,
  hasDuplicateParameters,
  isAllowedOAuthRedirect,
  isBoundToBrowser,
  isSameOriginFormPost,
  isValidConsentCsrfToken,
  normalizeRequestedScopes,
  openAuthorizeState,
  openConsentTicket,
  sealConsentTicket,
} from "./oauth";

import type { AppConfig } from "./config";
import type { AuthorizeState, ConsentTicket } from "./oauth";

void test("OAuth redirect allowlist accepts ChatGPT callbacks", () => {
  assert.equal(
    isAllowedOAuthRedirect(
      "https://chatgpt.com/connector/oauth/example-callback",
      false,
    ),
    true,
  );
  assert.equal(
    isAllowedOAuthRedirect("https://attacker.example/callback", false),
    false,
  );
});

void test("OAuth redirect allowlist rejects deceptive hosts and path prefixes", () => {
  assert.equal(
    isAllowedOAuthRedirect(
      "https://chatgpt.com.attacker.example/connector/oauth/callback",
      false,
    ),
    false,
  );
  assert.equal(
    isAllowedOAuthRedirect(
      "https://chatgpt.com/connector/oauthish/callback",
      false,
    ),
    false,
  );
});

void test("local redirects require an explicit development flag", () => {
  assert.equal(
    isAllowedOAuthRedirect("http://127.0.0.1:6274/callback", false),
    false,
  );
  assert.equal(
    isAllowedOAuthRedirect("http://127.0.0.1:6274/callback", true),
    true,
  );
  assert.equal(
    isAllowedOAuthRedirect("http://localhost.attacker.example/callback", true),
    false,
  );
  assert.equal(isAllowedOAuthRedirect("ftp://localhost/callback", true), false);
});

void test("the hosted service only grants the scopes it offers", () => {
  const readOnly = ["tesla.read"];
  const all = ["tesla.read", "tesla.climate"];
  assert.equal(normalizeRequestedScopes(undefined, all), "tesla.read");
  assert.equal(
    normalizeRequestedScopes("tesla.read tesla.climate", all),
    "tesla.read tesla.climate",
  );
  assert.equal(
    normalizeRequestedScopes("tesla.read tesla.climate", readOnly),
    "tesla.read",
  );
  assert.throws(
    () => normalizeRequestedScopes("tesla.actions", all),
    /unsupported/,
  );
  assert.throws(
    () => normalizeRequestedScopes("tesla.climate", all),
    /required/,
  );
});

void test("OAuth resource may repeat only when every value is identical", () => {
  const repeatedResource = new URLSearchParams([
    ["resource", "https://drive.bent.build/mcp"],
    ["resource", "https://drive.bent.build/mcp"],
  ]);
  assert.equal(hasDuplicateParameters(repeatedResource, ["resource"]), false);

  repeatedResource.set("state", "first");
  repeatedResource.append("state", "first");
  assert.equal(hasDuplicateParameters(repeatedResource, ["resource"]), true);

  const conflictingResources = new URLSearchParams([
    ["resource", "https://drive.bent.build/mcp"],
    ["resource", "https://attacker.example/mcp"],
  ]);
  assert.equal(
    hasDuplicateParameters(conflictingResources, ["resource"]),
    true,
  );
});

const testConfig: AppConfig = {
  appUrl: "https://drive.example.test",
  mcpResource: "https://drive.example.test/mcp",
  protectedResourceMetadataUrl:
    "https://drive.example.test/.well-known/oauth-protected-resource/mcp",
  databaseUrl: Redacted.make("postgres://synthetic@localhost/drive"),
  keys: new KeyRing(Buffer.alloc(32, 9).toString("base64url")),
  teslaClientId: "synthetic-tesla-client",
  teslaClientSecret: Redacted.make("synthetic-tesla-secret"),
  teslaRedirectUri: "https://drive.example.test/auth/tesla/callback",
  teslaAuthorizationEndpoint: "https://auth.example.test/oauth2/v3/authorize",
  teslaTokenEndpoint: "https://auth.example.test/oauth2/v3/token",
  teslaFleetApiBaseUrl: "https://fleet.example.test",
  teslaScopes: "openid offline_access vehicle_device_data",
  accessPolicy: {
    admins: { ids: [], usernames: [] },
    allowed: { ids: [], usernames: [] },
  },
  allowLocalOAuthRedirects: false,
  mcpAccessTokenTtlSeconds: 3_600,
  mcpRefreshTokenTtlSeconds: 86_400,
  mcpSessionTtlSeconds: 86_400,
  climateSigner: null,
};

const nowEpoch = 1_800_000_000;

const consentTicket: ConsentTicket = {
  kind: "oauth_consent",
  clerkUserId: "user_synthetic",
  expiresAtEpoch: nowEpoch + 600,
  request: {
    clientId: "tbc_client_synthetic",
    redirectUri: "https://chatgpt.com/connector/oauth/synthetic-callback",
    clientState: "client-state",
    codeChallenge: "c".repeat(43),
    resource: "https://drive.example.test/mcp",
    scopes: "tesla.read",
    userId: "6f1c2b8e-4a0d-4c1e-9f7a-2b3c4d5e6f70",
    userGeneration: 1,
  },
};

const authorizeState: AuthorizeState = {
  ...consentTicket.request,
  clerkUserId: consentTicket.clerkUserId,
  clerkSessionId: "sess_synthetic",
  browserSecretHash: "hash",
  signInId: "sign-in",
  expiresAtEpoch: nowEpoch + 600,
};

void test("consent tickets round-trip and expire", () => {
  const sealed = sealConsentTicket(consentTicket, testConfig);
  assert.match(sealed, /^v2(?:\.[\w-]+){4}$/);
  assert.equal(sealed.includes(consentTicket.request.clientState), false);
  assert.deepEqual(
    openConsentTicket(sealed, testConfig, nowEpoch),
    consentTicket,
  );
  assert.throws(
    () => openConsentTicket(sealed, testConfig, nowEpoch + 600),
    /expired/,
  );
});

void test("consent tickets and Tesla callback states are not interchangeable", () => {
  const sealedTicket = sealConsentTicket(consentTicket, testConfig);
  assert.throws(() => openAuthorizeState(sealedTicket, testConfig, nowEpoch));

  const teslaUrl = buildTeslaAuthorizationUrl(authorizeState, testConfig);
  const teslaState = teslaUrl.searchParams.get("state") ?? "";
  assert.deepEqual(
    openAuthorizeState(teslaState, testConfig, nowEpoch),
    authorizeState,
  );
  assert.throws(
    () => openAuthorizeState(teslaState, testConfig, nowEpoch + 600),
    /expired/,
  );
  assert.throws(() => openConsentTicket(teslaState, testConfig, nowEpoch));
});

void test("the Tesla sign-in is bound to one browser's cookie", () => {
  const binding = createBrowserBinding();
  const state = {
    ...authorizeState,
    browserSecretHash: binding.browserSecretHash,
  };
  const [cookie = ""] = binding.cookie.split(";");
  const [otherCookie = ""] = createBrowserBinding().cookie.split(";");
  const returned = (header?: string) =>
    new Request("https://drive.example.test/auth/tesla/callback", {
      headers: header === undefined ? {} : { cookie: header },
    });
  assert.equal(isBoundToBrowser(returned(cookie), state), true);
  assert.equal(
    isBoundToBrowser(returned(`first=1; ${cookie}; last=2`), state),
    true,
  );
  for (const header of [
    undefined,
    otherCookie,
    `${cookie}; ${cookie}`,
    cookie.replace("__Host-", ""),
  ]) {
    assert.equal(isBoundToBrowser(returned(header), state), false);
  }
});

void test("consent CSRF tokens are bound to the session and the request", () => {
  const sealed = sealConsentTicket(consentTicket, testConfig);
  const otherSealed = sealConsentTicket(
    { ...consentTicket, request: { ...consentTicket.request, clientId: "x" } },
    testConfig,
  );
  const token = consentCsrfToken(sealed, "sess_one", testConfig);
  assert.equal(
    isValidConsentCsrfToken(token, sealed, "sess_one", testConfig),
    true,
  );
  assert.equal(
    isValidConsentCsrfToken(token, sealed, "sess_two", testConfig),
    false,
  );
  assert.equal(
    isValidConsentCsrfToken(token, otherSealed, "sess_one", testConfig),
    false,
  );
  assert.equal(
    isValidConsentCsrfToken("short", sealed, "sess_one", testConfig),
    false,
  );
});

void test("consent decisions require a same-origin form post", () => {
  const post = (headers: Record<string, string>) =>
    new Request("https://drive.example.test/oauth/authorize", {
      method: "POST",
      headers,
    });
  assert.equal(
    isSameOriginFormPost(
      post({
        origin: "https://drive.example.test",
        "sec-fetch-site": "same-origin",
      }),
      testConfig,
    ),
    true,
  );
  assert.equal(
    isSameOriginFormPost(
      post({ origin: "https://drive.example.test" }),
      testConfig,
    ),
    true,
  );
  assert.equal(isSameOriginFormPost(post({}), testConfig), false);
  assert.equal(
    isSameOriginFormPost(
      post({ origin: "https://attacker.example" }),
      testConfig,
    ),
    false,
  );
  assert.equal(
    isSameOriginFormPost(post({ origin: "null" }), testConfig),
    false,
  );
  assert.equal(
    isSameOriginFormPost(
      post({
        origin: "https://drive.example.test",
        "sec-fetch-site": "cross-site",
      }),
      testConfig,
    ),
    false,
  );
});
