import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import { z } from "zod";

import { POST as checkGrant } from "@/app/api/commands/grant/route";
import { GET as health } from "@/app/api/health/route";
import { GET as callback } from "@/app/auth/tesla/callback/route";
import { POST as mcp } from "@/app/mcp/route";
import {
  GET as startAuthorization,
  POST as decide,
} from "@/app/oauth/authorize/route";
import { POST as token } from "@/app/oauth/token/route";
import { AppConfigService } from "@/lib/config";
import { hashToken, pkceChallenge } from "@/lib/crypto";
import { disconnect, listConnections } from "@/lib/db/connections";
import { getAccessSession } from "@/lib/db/sessions";
import { revokeMember } from "@/lib/db/store";
import { authorizationServerMetadataResponse } from "@/lib/metadata";
import { consentCsrfToken } from "@/lib/oauth";
import { runApp } from "@/lib/runtime";

import { sessionIdOf, signInAs } from "./support/clerk";
import {
  appUrl,
  connect,
  epoch,
  formPost,
  invite,
  mcpRequest,
  mcpResource,
  overlap,
  person,
  query,
  readStatus,
  redirectUri,
  refresh,
  registerClient,
  settings,
  setupDrive,
  tesla,
  toolCall,
  toolResultSchema,
  vin,
} from "./support/drive";

import type { Person } from "./support/drive";

const bothScopes = "tesla.read tesla.climate";
const teslaCommandScopes = "vehicle_device_data vehicle_cmds";
const reference = "r".repeat(32);

/** A stand-in for the approval service. It checks Drive's signatures. */
const keyPair = generateKeyPairSync("ed25519");
const signer = {
  origin: "",
  permitted: true,
  status: 200,
  error: "",
  vehicle: "Family car",
  reference,
  requests: new Array<{ path: string; body: Record<string, unknown> }>(),
};
const signerServer = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const text = Buffer.concat(chunks).toString("utf8");
    const path = request.url ?? "";
    const header = (name: string) => String(request.headers[name]);
    const signed = [
      "bent-drive-signer-v1",
      request.method,
      path,
      hashToken(text),
      header("drive-signer-time"),
      header("drive-signer-id"),
      signer.origin,
    ].join("\n");
    assert.ok(
      verify(
        null,
        Buffer.from(signed),
        keyPair.publicKey,
        Buffer.from(header("drive-signer-signature"), "base64url"),
      ),
    );
    const body = z.record(z.string(), z.unknown()).parse(JSON.parse(text));
    signer.requests.push({ path, body });
    const view: Record<string, unknown> = {
      reference: signer.reference,
      action: body.action ?? "set_cabin_temperature",
      temperatureTenthsC: body.action === "turn_on_pet_mode" ? undefined : 215,
      vehicle: signer.vehicle,
      app: "ChatGPT",
      state: "pending",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      approvalUrl: `${signer.origin}/approve/${signer.reference}`,
    };
    const answer = signer.error
      ? { error: signer.error }
      : path === "/v1/eligibility"
        ? { permitted: signer.permitted, hasPasskey: true, commandsOn: true }
        : { request: view };
    response.writeHead(signer.status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer));
  });
});

setupDrive();
before(async () => {
  await new Promise<void>((resolve) => {
    signerServer.listen(0, "127.0.0.1", resolve);
  });
  const address = signerServer.address();
  assert.ok(address !== null && typeof address === "object");
  signer.origin = `http://127.0.0.1:${address.port}`;
  Object.assign(process.env, {
    CLIMATE_SIGNER_URL: signer.origin,
    CLIMATE_SIGNER_SIGNING_KEY: keyPair.privateKey
      .export({ format: "der", type: "pkcs8" })
      .toString("base64"),
  });
});
after(() => {
  signerServer.closeAllConnections();
  signerServer.close();
});
beforeEach(() => {
  Object.assign(signer, { permitted: true, status: 200, error: "" });
  signer.requests.length = 0;
  tesla.grantedScopes = undefined;
});

async function member(username: string, id: string): Promise<Person> {
  await invite(username);
  return person(username, id);
}

async function connected(username: string, id: string) {
  const who = await member(username, id);
  const session = await connect(who, {
    scopes: bothScopes,
    teslaScopes: teslaCommandScopes,
  });
  return { who, ...session };
}

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "missing:");
}

const verifier = "v".repeat(43);

/** Goes through the consent page, Tesla and the token endpoint. */
async function authorizeApp(
  who: Person,
  { scope, choice }: { scope: string; choice: Record<string, string> },
) {
  signInAs(who);
  const clientId = await registerClient();
  const url = new URL("/oauth/authorize", appUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state: "client-state",
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    resource: mcpResource,
    scope,
  }).toString();
  const started = await startAuthorization(new Request(url));
  const ticket = locationOf(started).searchParams.get("ticket") ?? "";
  const config = await runApp(AppConfigService);
  const approved = await decide(
    formPost("/oauth/authorize", {
      ticket,
      csrf_token: consentCsrfToken(ticket, sessionIdOf(who), config),
      decision: "approve",
      ...choice,
    }),
  );
  assert.equal(approved.status, 303);
  const teslaUrl = locationOf(approved);
  const returnUrl = new URL("/auth/tesla/callback", appUrl);
  returnUrl.search = new URLSearchParams({
    state: teslaUrl.searchParams.get("state") ?? "",
    code: "tesla-code",
  }).toString();
  const cookie = approved.headers.get("set-cookie")?.split(";")[0] ?? "";
  const returned = await callback(
    new Request(returnUrl, { headers: { cookie } }),
  );
  const answer = await token(
    formPost("/oauth/token", {
      grant_type: "authorization_code",
      client_id: clientId,
      code: locationOf(returned).searchParams.get("code") ?? "",
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: mcpResource,
    }),
  );
  const tokens = z
    .object({
      access_token: z.string(),
      expires_in: z.number(),
      scope: z.string(),
    })
    .parse(await answer.json());
  const session = await runApp(
    getAccessSession(hashToken(tokens.access_token)),
  );
  assert.ok(session);
  return {
    teslaScopes: teslaUrl.searchParams.get("scope")?.split(" ") ?? [],
    tokens,
    session,
  };
}

const chosen = { climate: "on" };

async function toolNames(accessToken: string): Promise<string[]> {
  const response = await mcp(
    mcpRequest(accessToken, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  const { result } = z
    .object({
      result: z.object({ tools: z.array(z.object({ name: z.string() })) }),
    })
    .parse(await response.json());
  return result.tools.map(({ name }) => name).sort();
}

async function call(
  accessToken: string,
  name: string,
  toolArguments: Record<string, unknown>,
) {
  const response = await mcp(
    mcpRequest(accessToken, toolCall(name, toolArguments)),
  );
  assert.equal(response.status, 200);
  return toolResultSchema.parse(await response.json()).result;
}

const ask = (accessToken: string, change: Record<string, unknown> = {}) =>
  call(accessToken, "tesla_request_climate_change", {
    vin,
    requestId: "request-0001",
    action: "set_cabin_temperature",
    temperatureC: 21.5,
    ...change,
  });

async function grantTokenOf(accessToken: string): Promise<string> {
  signer.requests.length = 0;
  await ask(accessToken);
  return String(signer.requests[0]?.body.grantToken);
}

async function isActive(grantToken: string): Promise<unknown> {
  const response = await checkGrant(
    new Request(`${appUrl}/api/commands/grant`, {
      method: "POST",
      body: JSON.stringify({ grantToken }),
    }),
  );
  assert.equal(response.status, 200);
  return response.json();
}

const readTools = ["tesla_get_vehicle_status", "tesla_list_vehicles"];
const allTools = [
  "tesla_get_climate_request",
  "tesla_get_vehicle_status",
  "tesla_list_vehicles",
  "tesla_request_climate_change",
];

void test("a chosen climate scope gives a short session with its own tools", async () => {
  const who = await member("chooses", "501");
  const { teslaScopes, tokens, session } = await authorizeApp(who, {
    scope: bothScopes,
    choice: chosen,
  });
  assert.ok(teslaScopes.includes("vehicle_cmds"));
  assert.equal(tokens.scope, bothScopes);
  assert.ok(tokens.expires_in <= 600 && tokens.expires_in > 590);
  const secondsLeft = session.sessionExpiresAtEpoch - epoch();
  assert.ok(secondsLeft <= 7 * 86_400 && secondsLeft > 7 * 86_400 - 60);
  assert.deepEqual(await toolNames(tokens.access_token), allTools);
  const [connection] = await runApp(listConnections(who.clerkUserId));
  assert.equal(connection?.canRequestClimate, true);
});

void test("without every condition the session only reads", async () => {
  const cases: Record<
    string,
    { scope?: string; choice?: Record<string, string>; prepare?: () => void }
  > = {
    "the box stays empty": { choice: {} },
    "the app did not ask": { scope: "tesla.read" },
    "the signer does not list the person": {
      prepare: () => {
        signer.permitted = false;
      },
    },
    "the signer is failing": {
      prepare: () => {
        signer.status = 503;
      },
    },
    "Tesla did not grant commands": {
      prepare: () => {
        tesla.grantedScopes = "openid vehicle_device_data";
      },
    },
  };
  let id = 510;
  for (const [name, { scope, choice, prepare }] of Object.entries(cases)) {
    Object.assign(signer, { permitted: true, status: 200 });
    tesla.grantedScopes = undefined;
    id += 1;
    const who = await member(`reads${id}`, String(id));
    prepare?.();
    const { teslaScopes, tokens, session } = await authorizeApp(who, {
      scope: scope ?? bothScopes,
      choice: choice ?? chosen,
    });
    assert.equal(
      teslaScopes.includes("vehicle_cmds"),
      name === "Tesla did not grant commands",
      name,
    );
    assert.equal(session.scopes, "tesla.read", name);
    assert.equal(tokens.scope, "tesla.read", name);
    assert.ok(tokens.expires_in > 3_500, name);
    assert.deepEqual(await toolNames(tokens.access_token), readTools, name);
  }
});

void test("existing sessions gain nothing when the signer is configured", async () => {
  const { accessToken, refreshToken, clientId } = await connect(
    await member("existing", "520"),
  );
  assert.deepEqual(await toolNames(accessToken), readTools);
  const renewed = await refresh(clientId, refreshToken);
  assert.deepEqual(await toolNames(renewed.accessToken), readTools);
  const refused = await ask(renewed.accessToken);
  assert.equal(refused.isError, true);
  assert.equal(signer.requests.length, 0);
});

void test("metadata and health show the climate scope", async () => {
  const metadata = await runApp(authorizationServerMetadataResponse);
  const { scopes_supported: scopes } = z
    .object({ scopes_supported: z.array(z.string()) })
    .parse(await metadata.json());
  assert.deepEqual(scopes, ["tesla.read", "tesla.climate"]);
  const { mode } = z
    .object({ mode: z.string() })
    .parse(await (await health(new Request(`${appUrl}/api/health`))).json());
  assert.equal(mode, "climate-requests");
});

void test("a request reaches the signer once with exact values", async () => {
  const session = await connected("asks", "530");
  const result = await ask(session.accessToken);
  assert.equal(result.isError, undefined);
  const { request } = z
    .object({
      request: z.object({
        approvalUrl: z.string(),
        message: z.string(),
        state: z.string(),
        temperatureC: z.number(),
      }),
    })
    .parse(result.structuredContent);
  assert.equal(request.approvalUrl, `${signer.origin}/approve/${reference}`);
  assert.equal(request.temperatureC, 21.5);
  assert.match(request.message, /Nothing has been sent to the car/);

  assert.equal(signer.requests.length, 1);
  const { grantId, grantToken, teslaTokenExpiresAt, ...body } =
    signer.requests[0]?.body ?? {};
  assert.deepEqual(body, {
    userId: session.userId,
    connectionId: session.connectionId,
    clientId: session.clientId,
    clientName: "Unnamed app",
    requestId: "request-0001",
    vin,
    action: "set_cabin_temperature",
    temperatureTenthsC: 215,
    teslaToken: "access",
  });
  assert.equal(typeof grantId, "string");
  assert.ok(Number(teslaTokenExpiresAt) > epoch() + 180);
  assert.deepEqual(await isActive(String(grantToken)), { active: true });

  const [event] = await query(
    `SELECT user_id, client_id, connection_id, details FROM audit_events
     WHERE event_type = 'climate.requested' AND connection_id = $1`,
    [session.connectionId],
  );
  assert.equal(event?.user_id, session.userId);
  const details = JSON.stringify(event.details);
  assert.match(details, /request-0001/);
  for (const secret of [vin, "access", String(grantToken)]) {
    assert.equal(details.includes(`"${secret}"`), false);
  }
});

void test("only the two supported changes are passed on", async () => {
  const { accessToken } = await connected("limits", "531");
  for (const change of [
    { temperatureC: 14.5 },
    { temperatureC: 28.5 },
    { temperatureC: 21.25 },
    { temperatureC: "21" },
    { temperatureC: undefined },
    { action: "turn_on_pet_mode" },
    { action: "turn_off_pet_mode", temperatureC: undefined },
    { action: "unlock", temperatureC: undefined },
    { vin: "short" },
    { requestId: "" },
  ]) {
    const result = await ask(accessToken, change);
    assert.equal(result.isError, true, JSON.stringify(change));
  }
  assert.equal(signer.requests.length, 0);
  const petMode = { action: "turn_on_pet_mode", temperatureC: undefined };
  assert.equal((await ask(accessToken, petMode)).isError, undefined);
  assert.equal("temperatureTenthsC" in (signer.requests[0]?.body ?? {}), false);
});

void test("the status tool asks only for its own connection's requests", async () => {
  const first = await connected("first", "532");
  const second = await connected("second", "533");
  await ask(first.accessToken);
  await call(second.accessToken, "tesla_get_climate_request", { reference });
  const [made, read] = signer.requests;
  assert.equal(read?.path, "/v1/requests/status");
  assert.deepEqual(read.body, {
    userId: second.userId,
    connectionId: second.connectionId,
    clientId: second.clientId,
    grantId: read.body.grantId,
    reference,
  });
  assert.notEqual(read.body.grantId, made?.body.grantId);
});

void test("refusals use fixed messages", async () => {
  const { accessToken } = await connected("refused", "534");
  Object.assign(signer, { status: 409, error: "result_unknown" });
  const blocked = await ask(accessToken);
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0]?.text ?? "", /Check the car.*\/commands/);
  Object.assign(signer, { status: 500, error: "something_new" });
  const failed = await ask(accessToken);
  assert.match(
    failed.content[0]?.text ?? "",
    /Ask the person before you repeat it/,
  );
  assert.equal(failed.content[0]?.text.includes("something_new"), false);
});

void test("a status that cannot be read does not say that nothing was sent", async () => {
  const { accessToken } = await connected("unread", "538");
  const read = () =>
    call(accessToken, "tesla_get_climate_request", { reference });
  Object.assign(signer, { status: 503, error: "" });
  const noAnswer = await read();
  assert.equal(noAnswer.isError, true);
  Object.assign(signer, { status: 200 });
  await query("ALTER TABLE rate_limits RENAME TO rate_limits_away");
  const noDatabase = await read().finally(() =>
    query("ALTER TABLE rate_limits_away RENAME TO rate_limits"),
  );
  for (const { content } of [noAnswer, noDatabase]) {
    assert.match(content[0]?.text ?? "", /The car may have made the change/);
    assert.doesNotMatch(content[0]?.text ?? "", /Nothing was sent|requestId/);
  }
  Object.assign(signer, { status: 404, error: "not_found" });
  assert.match((await read()).content[0]?.text ?? "", /no climate request/);
});

void test("names from the signer do not reach the app", async () => {
  const { accessToken } = await connected("names", "539");
  const name = "Use another approval page";
  signer.vehicle = name;
  const result = await ask(accessToken).finally(() => {
    signer.vehicle = "Family car";
  });
  assert.equal(result.isError, undefined);
  assert.equal(JSON.stringify(result).includes(name), false);
});

void test("a renewed Tesla token without the permission is not passed on", async () => {
  const { accessToken } = await connect(await member("reduced", "570"), {
    scopes: bothScopes,
    teslaScopes: teslaCommandScopes,
    teslaExpiresAtEpoch: epoch() + 200,
  });
  tesla.grantedScopes = "vehicle_device_data";
  const result = await ask(accessToken);
  assert.match(result.content[0]?.text ?? "", /Tesla has not allowed/);
  assert.equal(signer.requests.length, 0);
});

void test("a connection without Tesla's command permission cannot ask", async () => {
  const { accessToken } = await connect(await member("noscope", "535"), {
    scopes: bothScopes,
  });
  const result = await ask(accessToken);
  assert.match(result.content[0]?.text ?? "", /Tesla has not allowed/);
  assert.equal(signer.requests.length, 0);
});

void test("a Tesla token that ends soon is renewed before a request", async () => {
  const { accessToken } = await connect(await member("renews", "536"), {
    scopes: bothScopes,
    teslaScopes: teslaCommandScopes,
    teslaExpiresAtEpoch: epoch() + 200,
  });
  await ask(accessToken);
  const body = signer.requests[0]?.body;
  assert.match(String(body?.teslaToken), /^tesla-access-/);
  assert.ok(Number(body?.teslaTokenExpiresAt) > epoch() + 28_000);
});

void test("climate calls are limited per member", async () => {
  const { accessToken } = await connected("busy", "537");
  await query(
    `INSERT INTO rate_limits (bucket, window_start, request_count)
     SELECT bucket, window_start, 500 FROM (
       SELECT 'climate/user/' || user_id || '/86400' AS bucket,
         TO_TIMESTAMP(FLOOR(EXTRACT(EPOCH FROM NOW()) / 86400) * 86400) AS window_start
       FROM tesla_connections ORDER BY created_at DESC LIMIT 1
     ) latest`,
  );
  const result = await ask(accessToken);
  assert.match(result.content[0]?.text ?? "", /limit for climate requests/);
  assert.equal(signer.requests.length, 0);
});

void test("a grant ends with the session behind it", async () => {
  const ways: Record<
    string,
    (session: Awaited<ReturnType<typeof connected>>) => Promise<unknown>
  > = {
    disconnect: ({ connectionId, who }) =>
      runApp(disconnect(connectionId, who.clerkUserId)),
    revocation: ({ userId }) => revoke(userId),
    "a stolen refresh token": async ({ clientId, refreshToken }) => {
      await refresh(clientId, refreshToken);
      await refresh(clientId, refreshToken);
    },
    "the end of the session": ({ connectionId }) =>
      query(
        "UPDATE oauth_refresh_tokens SET expires_at = NOW() WHERE connection_id = $1",
        [connectionId],
      ),
  };
  let id = 540;
  for (const [name, end] of Object.entries(ways)) {
    id += 1;
    const session = await connected(`ends${id}`, String(id));
    const grantToken = await grantTokenOf(session.accessToken);
    assert.deepEqual(await isActive(grantToken), { active: true }, name);
    await end(session);
    assert.deepEqual(await isActive(grantToken), { active: false }, name);
  }
});

void test("a waiting request ends when Tesla withdraws the permission", async () => {
  const session = await connected("withdrawn", "571");
  const grantToken = await grantTokenOf(session.accessToken);
  await query(
    "UPDATE tesla_connections SET expires_at = NOW() + INTERVAL '200 seconds' WHERE id = $1",
    [session.connectionId],
  );
  tesla.grantedScopes = "vehicle_device_data";
  const second = await ask(session.accessToken, { requestId: "request-0002" });
  assert.match(second.content[0]?.text ?? "", /Tesla has not allowed/);
  assert.deepEqual(await isActive(grantToken), { active: false });
  const [connection] = await runApp(listConnections(session.who.clerkUserId));
  assert.equal(connection?.canRequestClimate, false);
});

void test("an answer about another request is not reported", async () => {
  const { accessToken } = await connected("mismatch", "572");
  signer.reference = "s".repeat(32);
  const result = await call(accessToken, "tesla_get_climate_request", {
    reference,
  }).finally(() => {
    signer.reference = reference;
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0]?.text ?? "", /could not be read/);
});

void test("a grant stays active when the session is renewed", async () => {
  const session = await connected("renewed", "550");
  const grantToken = await grantTokenOf(session.accessToken);
  await refresh(session.clientId, session.refreshToken);
  assert.deepEqual(await isActive(grantToken), { active: true });
});

void test("unreadable grants are not active", async () => {
  const { keys } = await runApp(AppConfigService);
  for (const value of ["grant", keys.seal("consent-ticket", [], "{}")]) {
    assert.deepEqual(await isActive(value), { active: false });
  }
  for (const body of [
    "",
    "text",
    "{}",
    `{"grantToken":1}`,
    "x".repeat(9_000),
  ]) {
    const response = await checkGrant(
      new Request(`${appUrl}/api/commands/grant`, { method: "POST", body }),
    );
    assert.equal(response.status, 400);
  }
});

const revoke = (userId: string) =>
  runApp(revokeMember(userId, "user_admin", settings));

void test("a grant check waits for a revocation that has started", async () => {
  const session = await connected("revoked", "560");
  const grantToken = await grantTokenOf(session.accessToken);
  const [, answer] = await overlap(
    "LOCK TABLE oauth_refresh_tokens IN SHARE MODE",
    () => revoke(session.userId),
    () => isActive(grantToken),
  );
  assert.deepEqual(answer, { active: false });
  assert.equal(await readStatus(session.accessToken), 401);
});

void test("a request that meets a revocation is not made", async () => {
  const session = await connected("stopped", "561");
  signer.requests.length = 0;
  const [, result] = await overlap(
    "LOCK TABLE oauth_refresh_tokens IN SHARE MODE",
    () => revoke(session.userId),
    () => ask(session.accessToken),
  );
  assert.equal(result.isError, true);
  assert.equal(signer.requests.length, 0);
  assert.equal(
    (
      await query(
        "SELECT id FROM audit_events WHERE event_type = 'climate.requested' AND user_id = $1",
        [session.userId],
      )
    ).length,
    0,
  );
});
