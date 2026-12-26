import { Effect } from "effect";

import { AppConfigService } from "@/lib/config";
import {
  readSchemaVersion,
  requiredSchemaVersion,
} from "@/lib/db/schema-version";
import { withTimeLimits } from "@/lib/db/transaction";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

/**
 * Reports `schema_behind` with HTTP 503 until the database has the schema this
 * version needs. The release workflow promotes a deployment only after it
 * reports `ok`.
 */
export function GET(request: Request): Promise<Response> {
  const program = Effect.gen(function* () {
    const { climateSigner } = yield* AppConfigService;
    const schemaVersion = yield* withTimeLimits(readSchemaVersion);
    const isCurrent = schemaVersion >= requiredSchemaVersion;
    return Response.json(
      {
        name: "bent-drive-copilot",
        status: isCurrent ? "ok" : "schema_behind",
        mode: climateSigner ? "climate-requests" : "read-only",
        database: "connected",
        schemaVersion,
        requiredSchemaVersion,
      },
      {
        status: isCurrent ? 200 : 503,
        headers: { "cache-control": "no-store" },
      },
    );
  }).pipe(Effect.withSpan("health.database"));
  return runAppResponse("route.health", program, {
    "http.request.method": request.method,
  });
}
