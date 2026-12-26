import assert from "node:assert/strict";
import test from "node:test";

import { GET as callback } from "@/app/auth/tesla/callback/route";
import {
  GET as startAuthorization,
  POST as decide,
} from "@/app/oauth/authorize/route";
import { AppConfigService } from "@/lib/config";
import { revokeMember } from "@/lib/db/store";
import { consentCsrfToken } from "@/lib/oauth";
import { runApp } from "@/lib/runtime";

import { sessionIdOf, signInAs } from "./support/clerk";
import {
  appUrl,
  formPost,
  invite,
  mcpResource,
  person,
  query,
  redirectUri,
  registerClient,
  settings,
  setupDrive,
  tesla,
} from "./support/drive";

import type { Person } from "./support/drive";

setupDrive();

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "missing:");
}

/** Approves the consent page and returns what the browser takes to Tesla. */
async function approve(who: Person) {
  signInAs(who);
  const clientId = await registerClient();
  const authorizeUrl = new URL("/oauth/authorize", appUrl);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state: "client-state",
    code_challenge: "c".repeat(43),
    code_challenge_method: "S256",
    resource: mcpResource,
    // Climate changes are not set up here, so asking for them adds nothing.
    scope: "tesla.read tesla.climate",
  }).toString();
  const started = await startAuthorization(new Request(authorizeUrl));
  const ticket = locationOf(started).searchParams.get("ticket") ?? "";
  const config = await runApp(AppConfigService);
  const approved = await decide(
    formPost("/oauth/authorize", {
      ticket,
      csrf_token: consentCsrfToken(ticket, sessionIdOf(who), config),
      decision: "approve",
      climate: "on",
    }),
  );
  assert.equal(approved.status, 303);
  assert.equal(
    locationOf(approved).searchParams.get("scope"),
    "openid offline_access vehicle_device_data",
  );
  const setCookie = approved.headers.get("set-cookie") ?? "";
  return {
    setCookie,
    cookie: setCookie.split(";")[0] ?? "",
    state: locationOf(approved).searchParams.get("state") ?? "",
  };
}

function returnFromTesla(
  parameters: Record<string, string>,
  cookie: string | null,
): Promise<Response> {
  const url = new URL("/auth/tesla/callback", appUrl);
  url.search = new URLSearchParams(parameters).toString();
  return callback(
    new Request(url, { headers: cookie === null ? {} : { cookie } }),
  );
}

async function member(username: string, id: string): Promise<Person> {
  await invite(username);
  return person(username, id);
}

const connections = async () =>
  (await query("SELECT id FROM tesla_connections")).length;

function assertCookieCleared(response: Response, cookie: string): void {
  assert.equal(
    response.headers.get("set-cookie"),
    `${cookie.split("=")[0]}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`,
  );
}

void test("the approving browser completes the connection", async () => {
  const browser = await approve(await member("connects", "201"));
  assert.match(
    browser.setCookie,
    /^__Host-bent-drive-tesla-[\da-f]{16}=[\w-]{43}; Max-Age=600; Path=\/; Secure; HttpOnly; SameSite=Lax$/,
  );
  const before = await connections();
  const response = await returnFromTesla(
    { state: browser.state, code: "tesla-code" },
    browser.cookie,
  );
  const location = locationOf(response);
  assert.equal(`${location.origin}${location.pathname}`, redirectUri);
  assert.equal(location.searchParams.get("state"), "client-state");
  assert.match(location.searchParams.get("code") ?? "", /^tbc_code_/);
  assert.equal(await connections(), before + 1);
  assertCookieCleared(response, browser.cookie);
});

void test("a callback needs the cookie of the approving browser", async () => {
  const browser = await approve(await member("cookies", "202"));
  const other = await approve(person("cookies", "202"));
  const before = await connections();
  tesla.requests.length = 0;
  for (const cookie of [
    null,
    `${browser.cookie.split("=")[0]}=`,
    other.cookie,
    `${browser.cookie}; ${browser.cookie}`,
  ]) {
    const response = await returnFromTesla(
      { state: browser.state, code: "tesla-code" },
      cookie,
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("location"), null);
    assertCookieCleared(response, browser.cookie);
  }
  assert.equal(await connections(), before);
  assert.equal(tesla.requests.length, 0);
});

void test("a callback needs the account and session that approved it", async () => {
  const who = await member("sessions", "203");
  const browser = await approve(who);
  const before = await connections();
  for (const signedIn of [
    null,
    person("someone-else", "204"),
    { ...who, sessionId: "sess_another" },
  ]) {
    signInAs(signedIn);
    const response = await returnFromTesla(
      { state: browser.state, code: "tesla-code" },
      browser.cookie,
    );
    assert.equal(response.status, 403);
    assertCookieCleared(response, browser.cookie);
  }
  assert.equal(await connections(), before);
});

void test("a member revoked during the Tesla sign-in is not connected", async () => {
  const who = await member("revoked-midway", "205");
  const browser = await approve(who);
  const [row] = await query(
    "SELECT id FROM app_users WHERE github_user_id = '205'",
  );
  await runApp(revokeMember(String(row?.id), "user_admin", settings));
  tesla.requests.length = 0;
  const response = await returnFromTesla(
    { state: browser.state, code: "tesla-code" },
    browser.cookie,
  );
  const { searchParams } = locationOf(response);
  assert.equal(searchParams.get("error"), "access_denied");
  assert.equal(searchParams.has("code"), false);
  assert.equal(tesla.requests.length, 0);
  assertCookieCleared(response, browser.cookie);
});

void test("Tesla's error text is replaced with a fixed message", async () => {
  const browser = await approve(await member("declines", "206"));
  const response = await returnFromTesla(
    {
      state: browser.state,
      error: "unexpected_code",
      error_description: "Text supplied with the callback",
    },
    browser.cookie,
  );
  const { searchParams } = locationOf(response);
  assert.equal(searchParams.get("error"), "access_denied");
  assert.equal(
    searchParams.get("error_description"),
    "Tesla did not grant access.",
  );
  assertCookieCleared(response, browser.cookie);
});

void test("two sign-ins in one browser finish independently", async () => {
  const who = await member("two-tabs", "207");
  const first = await approve(who);
  const second = await approve(who);
  const failed = await returnFromTesla(
    { state: first.state, code: "tesla-code" },
    second.cookie,
  );
  assert.equal(failed.status, 403);
  assertCookieCleared(failed, first.cookie);
  const completed = await returnFromTesla(
    { state: second.state, code: "tesla-code" },
    `${first.cookie}; ${second.cookie}`,
  );
  assert.ok(locationOf(completed).searchParams.has("code"));
  assertCookieCleared(completed, second.cookie);
});

void test("a return without a code reports a failure to the client", async () => {
  const browser = await approve(await member("no-code", "208"));
  const response = await returnFromTesla(
    { state: browser.state },
    browser.cookie,
  );
  assert.equal(locationOf(response).searchParams.get("error"), "server_error");
  assertCookieCleared(response, browser.cookie);
});

void test("a Tesla sign-in completes once", async () => {
  const browser = await approve(await member("once", "209"));
  const parameters = { state: browser.state, code: "tesla-code" };
  await returnFromTesla(parameters, browser.cookie);
  const before = await connections();
  tesla.requests.length = 0;
  const again = await returnFromTesla(parameters, browser.cookie);
  assert.equal(again.status, 400);
  assert.equal(again.headers.get("location"), null);
  assert.equal(await connections(), before);
  assert.equal(tesla.requests.length, 0);
});

void test("a renewed invite does not revive an earlier sign-in", async () => {
  const who = await member("renewed", "210");
  const browser = await approve(who);
  const [row] = await query(
    "SELECT id FROM app_users WHERE github_user_id = '210'",
  );
  await runApp(revokeMember(String(row?.id), "user_admin", settings));
  await invite("renewed");
  await approve(who);
  const response = await returnFromTesla(
    { state: browser.state, code: "tesla-code" },
    browser.cookie,
  );
  assert.equal(locationOf(response).searchParams.get("error"), "access_denied");
});

void test("an unreadable state stays on this site", async () => {
  const response = await returnFromTesla(
    { state: "not-a-state", code: "tesla-code" },
    null,
  );
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("location"), null);
});
