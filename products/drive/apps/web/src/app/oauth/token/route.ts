import { Effect, Result } from "effect";
import { z } from "zod";

import type { AppConfig } from "@/lib/config";
import { AppConfigService } from "@/lib/config";
import { hashToken, pkceChallenge } from "@/lib/crypto";
import { removeExpiredRecords } from "@/lib/db/cleanup";
import type { SessionGrant } from "@/lib/db/session-record";
import {
  exchangeAuthorizationCodeForTokens,
  rotateRefreshToken,
} from "@/lib/db/sessions";
import { hasDuplicateParameters, oauthErrorResponse } from "@/lib/oauth";
import { readRequestText } from "@/lib/request-body";
import { runAppResponse } from "@/lib/runtime";
import { offeredScopes } from "@/lib/scopes";
import type { IssuedOAuthTokens } from "@/lib/token-service";
import { logOAuthTokensIssued, prepareOAuthTokens } from "@/lib/token-service";

export const runtime = "nodejs";

const authorizationCodeGrantSchema = z.object({
  grant_type: z.literal("authorization_code"),
  client_id: z.string().min(1),
  code: z.string().min(1),
  redirect_uri: z.string().url(),
  code_verifier: z.string().min(43).max(128),
  resource: z.string().url(),
});

const refreshTokenGrantSchema = z.object({
  grant_type: z.literal("refresh_token"),
  client_id: z.string().min(1),
  refresh_token: z.string().min(1),
  resource: z.string().url(),
});

export function POST(request: Request): Promise<Response> {
  const program = Effect.gen(function* () {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.startsWith("application/x-www-form-urlencoded")) {
      return oauthErrorResponse(
        "invalid_request",
        "The token endpoint requires form-encoded input.",
      );
    }
    const bodyResult = yield* Effect.result(readRequestText(request, 16_384));
    if (Result.isFailure(bodyResult)) {
      return oauthErrorResponse(
        "invalid_request",
        "The token request could not be read.",
        bodyResult.failure.reason === "too_large" ? 413 : 400,
      );
    }
    const parameters = new URLSearchParams(bodyResult.success);
    if (hasDuplicateParameters(parameters, ["resource"])) {
      return oauthErrorResponse(
        "invalid_request",
        "OAuth parameters must not be repeated.",
      );
    }
    const form = Object.fromEntries(parameters);
    const config = yield* AppConfigService;

    if (form.grant_type === "authorization_code") {
      const parsed = authorizationCodeGrantSchema.safeParse(form);
      if (!parsed.success || parsed.data.resource !== config.mcpResource) {
        return oauthErrorResponse(
          "invalid_request",
          "The authorization-code request is invalid.",
        );
      }
      const prepared = yield* prepareOAuthTokens();
      const exchange = yield* exchangeAuthorizationCodeForTokens(
        hashToken(parsed.data.code),
        parsed.data.client_id,
        parsed.data.redirect_uri,
        parsed.data.resource,
        pkceChallenge(parsed.data.code_verifier),
        prepared.material,
      );
      if (exchange.status === "replayed") {
        yield* Effect.logWarning(
          "oauth.authorization_code.replay_detected",
        ).pipe(Effect.annotateLogs({ clientId: parsed.data.client_id }));
      }
      if (exchange.status !== "issued") {
        return oauthErrorResponse(
          "invalid_grant",
          "The authorization code is invalid or expired.",
        );
      }
      yield* logOAuthTokensIssued(exchange.grant);
      yield* Effect.logInfo("oauth.token.authorization_code_exchanged").pipe(
        Effect.annotateLogs({
          clientId: exchange.grant.clientId,
          connectionId: exchange.grant.connectionId,
        }),
      );
      yield* removeExpiredRecords;
      return tokenResponse(prepared.response, exchange.grant, config);
    }

    if (form.grant_type === "refresh_token") {
      const parsed = refreshTokenGrantSchema.safeParse(form);
      if (!parsed.success || parsed.data.resource !== config.mcpResource) {
        return oauthErrorResponse(
          "invalid_request",
          "The refresh-token request is invalid.",
        );
      }
      const prepared = yield* prepareOAuthTokens();
      const rotation = yield* rotateRefreshToken(
        hashToken(parsed.data.refresh_token),
        parsed.data.client_id,
        parsed.data.resource,
        prepared.material,
      );
      if (rotation.status === "replayed") {
        yield* Effect.logWarning("oauth.refresh_token.replay_detected").pipe(
          Effect.annotateLogs({ clientId: parsed.data.client_id }),
        );
        return oauthErrorResponse(
          "invalid_grant",
          "Refresh-token reuse was detected and the token family was revoked. Reconnect Tesla.",
        );
      }
      if (rotation.status === "invalid") {
        return oauthErrorResponse(
          "invalid_grant",
          "The refresh token is invalid or expired.",
        );
      }
      yield* logOAuthTokensIssued(rotation.grant);
      yield* Effect.logInfo("oauth.token.refreshed").pipe(
        Effect.annotateLogs({
          clientId: rotation.grant.clientId,
          connectionId: rotation.grant.connectionId,
        }),
      );
      yield* removeExpiredRecords;
      return tokenResponse(prepared.response, rotation.grant, config);
    }

    return oauthErrorResponse(
      "unsupported_grant_type",
      "Only authorization_code and refresh_token are supported.",
    );
  });

  return runAppResponse("route.oauth.token", program, {
    "http.request.method": request.method,
  });
}

function tokenResponse(
  tokens: IssuedOAuthTokens,
  { expiresAtEpoch, scopes }: SessionGrant,
  config: AppConfig,
): Response {
  const offered = offeredScopes(config);
  const secondsLeft = expiresAtEpoch - Math.floor(Date.now() / 1_000);
  return Response.json(
    {
      ...tokens,
      expires_in: Math.max(1, Math.min(tokens.expires_in, secondsLeft)),
      scope: scopes
        .split(" ")
        .filter((scope) => offered.includes(scope))
        .join(" "),
    },
    {
      headers: {
        "cache-control": "no-store",
        pragma: "no-cache",
      },
    },
  );
}
