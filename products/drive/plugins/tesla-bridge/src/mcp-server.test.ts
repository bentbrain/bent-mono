import assert from "node:assert/strict";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";

import { createMcpServer } from "./mcp-server.js";
import { MockTeslaAdapter } from "./tesla-adapter.js";

const statusResultSchema = z.object({
  structuredContent: z.object({
    status: z.object({ vin: z.string(), dataSource: z.literal("mock") }),
  }),
});

void test("MCP exposes only read tools", async () => {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const server = createMcpServer(new MockTeslaAdapter());
  const client = new Client({ name: "tesla-bridge-test", version: "0.1.0" });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map(({ name, annotations }) => [name, annotations?.readOnlyHint]),
      [
        ["tesla_list_vehicles", true],
        ["tesla_get_vehicle_status", true],
      ],
    );

    const vin = "TESTV1N0000000001";
    const response = await client.callTool({
      name: "tesla_get_vehicle_status",
      arguments: { vin },
    });
    const { status } = statusResultSchema.parse(response).structuredContent;
    assert.equal(status.vin, vin);
  } finally {
    await client.close();
    await server.close();
  }
});
