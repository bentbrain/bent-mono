import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { loadConfig } from "./config.js";
import { createTeslaAdapter } from "./tesla-adapter.js";
import { TeslaTokenStore } from "./token-store.js";

void test("live mode renews a refused token and reads vehicles", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tesla-bridge-live-"));
  const requests: string[] = [];
  let redirects = false;
  const tesla = createServer((request, response) => {
    const { authorization = "none" } = request.headers;
    requests.push(`${request.method} ${request.url} ${authorization}`);
    if (redirects) {
      response.writeHead(307, { location: "/elsewhere" }).end();
      return;
    }
    const isRenewed = authorization === "Bearer renewed";
    response.writeHead(request.method === "POST" || isRenewed ? 200 : 401, {
      "content-type": "application/json",
    });
    response.end(
      JSON.stringify(
        request.method === "POST"
          ? {
              access_token: "renewed",
              refresh_token: "refresh-2",
              expires_in: 3_600,
            }
          : {
              response: [
                {
                  vin: "TESTV1N0000000001",
                  display_name: "Nova\nEV",
                  state: "online",
                },
              ],
            },
      ),
    );
  });
  tesla.listen(0, "127.0.0.1");
  await once(tesla, "listening");
  const address = tesla.address();
  assert.ok(address !== null && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}`;
  const tokenFile = join(folder, "tokens.json");

  try {
    await new TeslaTokenStore(tokenFile, endpoint).saveResponse({
      access_token: "refused",
      refresh_token: "refresh-1",
      expires_in: 3_600,
    });
    const adapter = createTeslaAdapter(
      loadConfig({
        TESLA_CLIENT_ID: "client",
        TESLA_FLEET_API_BASE_URL: `${endpoint}/fleet`,
        TESLA_MODE: "live",
        TESLA_TOKEN_ENDPOINT: `${endpoint}/token`,
        TESLA_TOKEN_FILE: tokenFile,
      }),
    );
    assert.deepEqual(await adapter.listVehicles(), [
      { vin: "TESTV1N0000000001", displayName: "Nova EV", state: "online" },
    ]);
    assert.deepEqual(requests, [
      "GET /fleet/api/1/vehicles Bearer refused",
      "POST /token none",
      "GET /fleet/api/1/vehicles Bearer renewed",
    ]);

    redirects = true;
    await assert.rejects(adapter.listVehicles());
    assert.equal(requests.length, 4);
  } finally {
    tesla.close();
    await rm(folder, { force: true, recursive: true });
  }
});
