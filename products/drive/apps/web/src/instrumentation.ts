import { registerOTel } from "@vercel/otel";

import { urlRedactingSpanProcessor } from "./lib/telemetry";

export function register(): void {
  registerOTel({
    serviceName: "bent-drive-copilot",
    spanProcessors: [urlRedactingSpanProcessor, "auto"],
  });
}
