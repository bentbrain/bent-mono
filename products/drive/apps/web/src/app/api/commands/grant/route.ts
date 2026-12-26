import { Effect, Result } from "effect";
import { z } from "zod";

import { openCommandGrant } from "@/lib/climate/grant";
import { AppConfigService } from "@/lib/config";
import { isCommandGrantActive } from "@/lib/db/climate";
import { readRequestText } from "@/lib/request-body";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

const grantCheckSchema = z.strictObject({ grantToken: z.string().min(1) });

/**
 * Answers the climate signer, just before it sends an approved change, whether
 * the app that asked still has access.
 */
export function POST(request: Request): Promise<Response> {
  const program = Effect.gen(function* () {
    const { climateSigner, keys } = yield* AppConfigService;
    if (!climateSigner) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    const body = yield* Effect.result(readRequestText(request, 8_192));
    const parsed = Result.isSuccess(body)
      ? grantCheckSchema.safeParse(parseJson(body.success))
      : null;
    if (!parsed?.success) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const grant = openCommandGrant(
      parsed.data.grantToken,
      keys,
      Math.floor(Date.now() / 1_000),
    );
    const active = grant !== null && (yield* isCommandGrantActive(grant));
    return Response.json(
      { active },
      { headers: { "cache-control": "no-store" } },
    );
  }).pipe(Effect.withSpan("climate.grant.check"));

  return runAppResponse("route.commands.grant", program, {
    "http.request.method": request.method,
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
