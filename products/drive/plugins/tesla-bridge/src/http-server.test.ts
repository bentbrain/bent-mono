import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";

import { createBridgeHttpServer } from "./http-server.js";
import { MockTeslaAdapter } from "./tesla-adapter.js";

import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";

void test("the HTTP server answers only local programs", async () => {
  const server = createBridgeHttpServer(new MockTeslaAdapter());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const { port } = address;

  const send = async (headers: OutgoingHttpHeaders, method = "POST") => {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = request(
        {
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            ...headers,
          },
          host: "127.0.0.1",
          method,
          path: "/mcp",
          port,
        },
        resolve,
      );
      outgoing.on("error", reject);
      outgoing.end(
        method === "POST"
          ? JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" })
          : undefined,
      );
    });
    response.resume();
    assert.equal(response.headers["access-control-allow-origin"], undefined);
    return response.statusCode;
  };

  try {
    assert.equal(await send({}), 200);
    assert.equal(await send({ host: `localhost:${port}` }), 200);
    assert.equal(await send({ origin: `http://localhost:${port}` }), 200);

    assert.equal(await send({ host: `site.example.test:${port}` }), 403);
    assert.equal(await send({ host: "127.0.0.1:1" }), 403);
    for (const origin of [
      "https://site.example.test",
      "http://localhost:3000",
      "null",
    ]) {
      assert.equal(await send({ origin }), 403, origin);
      assert.equal(await send({ origin }, "OPTIONS"), 403, origin);
    }
  } finally {
    server.close();
  }
});
