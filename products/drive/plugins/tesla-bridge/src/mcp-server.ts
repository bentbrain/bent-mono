import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { vinSchema } from "./domain.js";

import type { TeslaAdapter } from "./tesla-adapter.js";

const vinInput = vinSchema.describe("VIN returned by tesla_list_vehicles");

export function createMcpServer(adapter: TeslaAdapter): McpServer {
  const server = new McpServer(
    { name: "tesla-bridge", version: "0.2.0" },
    {
      instructions:
        "Reads Tesla vehicle information. It cannot change or control a vehicle. Never invent VINs.",
    },
  );

  server.registerTool(
    "tesla_list_vehicles",
    {
      title: "List linked Tesla vehicles",
      description:
        "Lists Tesla vehicles available to the authenticated connection.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const vehicles = await adapter.listVehicles();
        return {
          content: [
            {
              type: "text",
              text: `Found ${vehicles.length} linked vehicle(s).`,
            },
          ],
          structuredContent: { vehicles },
        };
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "tesla_get_vehicle_status",
    {
      title: "Get Tesla vehicle status",
      description:
        "Returns current battery, charging, lock, cabin climate, and Sentry state for one linked Tesla.",
      inputSchema: { vin: vinInput },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ vin }) => {
      try {
        const status = await adapter.getVehicleStatus(vin);
        return {
          content: [
            {
              type: "text",
              text: `${status.displayName} is ${status.state}; battery ${status.batteryLevel ?? "unknown"}%.`,
            },
          ],
          structuredContent: { status },
        };
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  return server;
}

type ToolFailure = {
  content: { type: "text"; text: string }[];
  structuredContent: { error: string };
  isError: true;
};

function toolFailure(error: unknown): ToolFailure {
  const message =
    error instanceof Error ? error.message : "Unknown Tesla Bridge error.";
  return {
    content: [{ type: "text", text: message }],
    structuredContent: { error: message },
    isError: true,
  };
}
