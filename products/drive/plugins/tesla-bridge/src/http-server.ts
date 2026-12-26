import { createServer } from "node:http";

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { createMcpServer } from "./mcp-server.js";

import type { TeslaAdapter } from "./tesla-adapter.js";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

const mcpMethods = new Set(["POST", "GET", "DELETE"]);

/** Serves MCP to programs on this computer. */
export function createBridgeHttpServer(adapter: TeslaAdapter): Server {
  return createServer((request, response) => {
    void handleHttpRequest(adapter, request, response);
  });
}

async function handleHttpRequest(
  adapter: TeslaAdapter,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!isLocalRequest(request)) {
    response.writeHead(403).end("Forbidden");
    return;
  }
  const [path] = (request.url ?? "").split("?");

  if (request.method === "GET" && path === "/") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ name: "tesla-bridge", status: "ok" }));
    return;
  }

  if (path !== "/mcp" || !mcpMethods.has(request.method ?? "")) {
    response.writeHead(404).end("Not Found");
    return;
  }

  const server = createMcpServer(adapter);
  const transport = new StreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  response.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(request, response);
  } catch (error) {
    console.error(error);
    if (!response.headersSent) {
      response.writeHead(500).end("Internal server error");
    }
  }
}

/**
 * Whether a request names this server by its loopback address. A web page sends
 * its own Origin, and a name that points here sends its own Host.
 */
function isLocalRequest({ headers, socket }: IncomingMessage): boolean {
  const hosts = ["127.0.0.1", "localhost"].map(
    (name) => `${name}:${socket.localPort}`,
  );
  return (
    hosts.includes(headers.host ?? "") &&
    (headers.origin === undefined ||
      hosts.some((host) => headers.origin === `http://${host}`))
  );
}
