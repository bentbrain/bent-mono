import { Effect } from "effect";

import { getSchemaVersion } from "@/lib/db/schema-version";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

export function GET(request: Request): Promise<Response> {
  const program = Effect.gen(function* () {
    const schemaVersion = yield* getSchemaVersion;
    return Response.json(
      {
        name: "bent-drive-copilot",
        status: "ok",
        mode: "read-only",
        database: "connected",
        schemaVersion,
      },
      { headers: { "cache-control": "no-store" } },
    );
  }).pipe(Effect.withSpan("health.database"));
  return runAppResponse("route.health", program, {
    "http.request.method": request.method,
  });
}
