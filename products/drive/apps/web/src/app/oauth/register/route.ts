import { Data, Effect, Result } from "effect";

import { AppConfigService } from "@/lib/config";
import { randomToken } from "@/lib/crypto";
import { removeExpiredRecords } from "@/lib/db/cleanup";
import {
  findExceededRateLimit,
  registrationLimits,
} from "@/lib/db/rate-limits";
import { registerOAuthClient } from "@/lib/db/store";
import {
  dynamicClientRegistrationSchema,
  isAllowedOAuthRedirect,
  oauthErrorResponse,
} from "@/lib/oauth";
import { readRequestText } from "@/lib/request-body";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

class RequestJsonError extends Data.TaggedError("RequestJsonError")<{
  message: string;
}> {}

export function POST(request: Request): Promise<Response> {
  const program = Effect.gen(function* () {
    const bodyResult = yield* Effect.result(
      readRequestText(request, 16_384).pipe(
        Effect.flatMap((text) =>
          Effect.try({
            try: (): unknown => JSON.parse(text),
            catch: () =>
              new RequestJsonError({
                message: "The request body must be valid JSON.",
              }),
          }),
        ),
      ),
    );
    if (Result.isFailure(bodyResult)) {
      const tooLarge =
        bodyResult.failure._tag === "RequestBodyError" &&
        bodyResult.failure.reason === "too_large";
      return oauthErrorResponse(
        "invalid_client_metadata",
        tooLarge
          ? "The client metadata is too large."
          : "The request body must be valid JSON.",
        tooLarge ? 413 : 400,
      );
    }

    const parsed = dynamicClientRegistrationSchema.safeParse(
      bodyResult.success,
    );
    if (!parsed.success) {
      return oauthErrorResponse(
        "invalid_client_metadata",
        "The client metadata is invalid.",
      );
    }

    const config = yield* AppConfigService;
    if (
      parsed.data.redirect_uris.some(
        (redirectUri) =>
          !isAllowedOAuthRedirect(redirectUri, config.allowLocalOAuthRedirects),
      )
    ) {
      return oauthErrorResponse(
        "invalid_redirect_uri",
        "Redirect URIs must be ChatGPT connector callbacks or explicitly enabled local development callbacks.",
      );
    }
    if (
      parsed.data.grant_types &&
      !parsed.data.grant_types.includes("authorization_code")
    ) {
      return oauthErrorResponse(
        "invalid_client_metadata",
        "The authorization_code grant type is required.",
      );
    }
    if (
      parsed.data.response_types &&
      !parsed.data.response_types.includes("code")
    ) {
      return oauthErrorResponse(
        "invalid_client_metadata",
        "The code response type is required.",
      );
    }

    const address =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      "unknown";
    const exceededLimit = yield* findExceededRateLimit(
      registrationLimits(config.keys.fingerprint("ip-address", address)),
    );
    if (exceededLimit) {
      return Response.json(
        {
          error: "too_many_requests",
          error_description: "Too many client registrations. Try again later.",
        },
        {
          status: 429,
          headers: { "cache-control": "no-store", "retry-after": "3600" },
        },
      );
    }
    yield* removeExpiredRecords;

    const clientId = randomToken("tbc_client_");
    yield* registerOAuthClient(
      clientId,
      parsed.data.redirect_uris,
      parsed.data.client_name ?? null,
    );
    yield* Effect.logInfo("oauth.client.registered").pipe(
      Effect.annotateLogs({
        clientId,
        redirectCount: parsed.data.redirect_uris.length,
      }),
    );
    return Response.json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: parsed.data.client_name,
        redirect_uris: parsed.data.redirect_uris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      {
        status: 201,
        headers: { "cache-control": "no-store" },
      },
    );
  });

  return runAppResponse("route.oauth.register", program, {
    "http.request.method": request.method,
  });
}
