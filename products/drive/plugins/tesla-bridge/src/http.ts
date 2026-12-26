import { createBridgeHttpServer } from "./http-server.js";
import { createRuntime } from "./runtime.js";

const { adapter, config } = createRuntime();
if (config.mode === "live") {
  throw new Error(
    "Live HTTP mode is intentionally disabled until OAuth 2.1 resource-server authentication is implemented. Use stdio for developer-only live testing.",
  );
}

createBridgeHttpServer(adapter).listen(config.port, "127.0.0.1", () => {
  console.log(
    `Tesla Bridge MCP listening on http://127.0.0.1:${config.port}/mcp`,
  );
});
