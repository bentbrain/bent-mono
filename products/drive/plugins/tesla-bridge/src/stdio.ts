import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createMcpServer } from "./mcp-server.js";
import { createRuntime } from "./runtime.js";

const server = createMcpServer(createRuntime().adapter);
const transport = new StdioServerTransport();

await server.connect(transport);
