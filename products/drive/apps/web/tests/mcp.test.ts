import assert from "node:assert/strict";
import test from "node:test";

import { POST as checkGrant } from "@/app/api/commands/grant/route";
import { GET as health } from "@/app/api/health/route";
import { POST as mcp } from "@/app/mcp/route";
import { POST as register } from "@/app/oauth/register/route";
import { POST as token } from "@/app/oauth/token/route";
import {
  authorizationServerMetadataResponse,
  mcpProtectedResourceMetadataResponse,
  rootProtectedResourceMetadataResponse,
} from "@/lib/metadata";
import { runApp } from "@/lib/runtime";

import {
  appUrl,
  connect,
  epoch,
  invite,
  mcpRequest,
  person,
  query,
  setupDrive,
  tesla,
  toolCall,
  toolResultSchema,
  vin,
} from "./support/drive";

setupDrive();

const status = () => toolCall("tesla_get_vehicle_status", { vin });

async function connectedMember(username: string, id: string) {
  await invite(username);
  return connect(person(username, id));
}

async function callTool(accessToken: string, body: unknown) {
  const response = await mcp(mcpRequest(accessToken, body));
  assert.equal(response.status, 200);
  return toolResultSchema.parse(await response.json()).result;
}

void test("vehicle names and charging states are cleaned before use", async () => {
  const { accessToken } = await connectedMember("names", "401");
  tesla.vehicleName = `Nova\n\u202e${"long ".repeat(40)}`;
  tesla.chargingState = "Something new from Tesla";
  const { structuredContent } = await callTool(accessToken, status());
  tesla.vehicleName = "Nova";
  tesla.chargingState = "Charging";
  assert.deepEqual(
    {
      ...(typeof structuredContent?.status === "object"
        ? structuredContent.status
        : {}),
      observedAt: undefined,
    },
    {
      vin,
      displayName: "Nova long long long long long long long",
      state: "online",
      batteryLevel: null,
      estimatedRangeKm: null,
      chargingState: "Unknown",
      chargeLimitPercent: null,
      locked: null,
      cabinTempC: null,
      climateOn: null,
      sentryMode: null,
      observedAt: undefined,
    },
  );
});

void test("a response for another vehicle is refused", async () => {
  const { accessToken } = await connectedMember("other-vehicle", "402");
  const result = await callTool(
    accessToken,
    toolCall("tesla_get_vehicle_status", { vin: "TESTV1N0000000002" }),
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0]?.text ?? "", /unreadable response/);
});

void test("each request carries one message", async () => {
  const { accessToken } = await connectedMember("single", "403");
  tesla.requests.length = 0;
  const response = await mcp(mcpRequest(accessToken, [toolCall(), toolCall()]));
  assert.equal(response.status, 400);
  assert.equal(tesla.requests.length, 0);
});

void test("request bodies are limited while they are read", async () => {
  const { accessToken } = await connectedMember("sizes", "404");
  let sent = 0;
  const endless = () =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536).fill(32));
      },
    });
  const post = (path: string, headers: Record<string, string>) => {
    const init = { method: "POST", headers, body: endless(), duplex: "half" };
    return new Request(`${appUrl}${path}`, init);
  };
  const responses = [
    await mcp(post("/mcp", { authorization: `Bearer ${accessToken}` })),
    await register(post("/oauth/register", {})),
    await token(
      post("/oauth/token", {
        "content-type": "application/x-www-form-urlencoded",
      }),
    ),
  ];
  assert.deepEqual(
    responses.map((response) => response.status),
    [413, 413, 413],
  );
  assert.ok(sent < 1_048_576);
});

void test("an unauthenticated body is not read", async () => {
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        assert.fail("The body was read.");
      },
    },
    { highWaterMark: 0 },
  );
  const init = { method: "POST", body, duplex: "half" };
  const response = await mcp(new Request(`${appUrl}/mcp`, init));
  assert.equal(response.status, 401);
});

void test("slow Tesla sign-ins leave the service responsive", async () => {
  const slow = await Promise.all(
    ["405", "406", "407"].map(async (id) => {
      await invite(id);
      return connect(person(`slow-${id}`, id), {
        teslaExpiresAtEpoch: epoch() - 60,
      });
    }),
  );
  const working = await connectedMember("working", "408");
  tesla.stallTokenRequests = true;
  const calls = slow.map(({ accessToken }) =>
    mcp(mcpRequest(accessToken, toolCall())),
  );
  await new Promise((resolve) => setTimeout(resolve, 500));

  const startedAt = Date.now();
  const healthResponse = await health(new Request(`${appUrl}/api/health`));
  assert.equal(healthResponse.status, 200);
  const result = await callTool(working.accessToken, toolCall());
  assert.equal(result.isError, undefined);
  assert.ok(Date.now() - startedAt < 2_000);

  const first = await calls[0];
  tesla.stallTokenRequests = false;
  assert.ok(first);
  const failed = toolResultSchema.parse(await first.json()).result;
  assert.equal(
    failed.content[0]?.text,
    "Tesla did not answer in time. Try again in a minute.",
  );
  await Promise.all(calls);
});

void test("an expired Tesla token is refreshed once for concurrent calls", async () => {
  await invite("409");
  const { accessToken, connectionId } = await connect(person("shared", "409"), {
    teslaExpiresAtEpoch: epoch() - 60,
  });
  tesla.requests.length = 0;
  await Promise.all(
    Array.from({ length: 4 }, () => callTool(accessToken, toolCall())),
  );
  assert.equal(
    tesla.requests.filter(({ path }) => path === "/token").length,
    1,
  );
  const [row] = await query(
    "SELECT token_version FROM tesla_connections WHERE id = $1",
    [connectionId],
  );
  assert.equal(Number(row?.token_version), 2);
});

void test("health reports the schema version", async () => {
  const response = await health(new Request(`${appUrl}/api/health`));
  assert.deepEqual(await response.json(), {
    name: "bent-drive-copilot",
    status: "ok",
    mode: "read-only",
    database: "connected",
    schemaVersion: 2,
    requiredSchemaVersion: 2,
  });
});

void test("without a climate signer Drive only reads", async () => {
  await invite("reader");
  // Even a session that somehow holds the scope has no climate tools.
  const { accessToken } = await connect(person("reader", "412"), {
    scopes: "tesla.read tesla.climate",
    teslaScopes: "vehicle_device_data vehicle_cmds",
  });
  const list = await mcp(
    mcpRequest(accessToken, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
  );
  assert.doesNotMatch(await list.text(), /tesla\.climate|climate_change/);
  for (const metadata of [
    authorizationServerMetadataResponse,
    mcpProtectedResourceMetadataResponse,
    rootProtectedResourceMetadataResponse,
  ]) {
    assert.doesNotMatch(await (await runApp(metadata)).text(), /climate/);
  }
  const grant = await checkGrant(
    new Request(`${appUrl}/api/commands/grant`, {
      method: "POST",
      body: JSON.stringify({ grantToken: "grant" }),
    }),
  );
  assert.equal(grant.status, 404);
});
