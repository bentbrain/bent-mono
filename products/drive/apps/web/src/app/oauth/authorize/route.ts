import { randomUUID } from "node:crypto";

import { auth } from "@clerk/nextjs/server";
import { Data, Effect, Result } from "effect";

import { AppConfigService } from "@/lib/config";
import { authorizeGithubIdentity, getOAuthClient } from "@/lib/db/store";
import { getClerkIdentity } from "@/lib/identity";
import {
  authorizationRequestSchema,
  buildTeslaAuthorizationUrl,
  consentDecisionSchema,
  consentTicketTtlSeconds,
  hasDuplicateParameters,
  isSameOriginFormPost,
  isValidConsentCsrfToken,
  normalizeRequestedScopes,
  oauthErrorResponse,
  openConsentTicket,
  redirectWithOAuthResult,
  sealConsentTicket,
} from "@/lib/oauth";
import { runAppResponse } from "@/lib/runtime";

export const runtime = "nodejs";

class ScopeValidationError extends Data.TaggedError("ScopeValidationError")<{
  message: string;
}> {}

class ConsentTicketError extends Data.TaggedError("ConsentTicketError")<{
  message: string;
}> {}

export async function GET(request: Request): Promise<Response> {
  const protectedAuth = await auth.protect();
  const requestUrl = new URL(request.url);
  const program = Effect.gen(function* () {
    if (hasDuplicateParameters(requestUrl.searchParams, ["resource"])) {
      return oauthErrorResponse(
        "invalid_request",
        "OAuth parameters must not be repeated.",
      );
    }
    const parsed = authorizationRequestSchema.safeParse(
      Object.fromEntries(requestUrl.searchParams),
    );
    if (!parsed.success) {
      return oauthErrorResponse(
        "invalid_request",
        "The authorization request is incomplete or invalid.",
      );
    }

    const client = yield* getOAuthClient(parsed.data.client_id);
    if (!client) {
      return oauthErrorResponse(
        "unauthorized_client",
        "The OAuth client is not registered.",
      );
    }
    if (!client.redirectUris.includes(parsed.data.redirect_uri)) {
      return oauthErrorResponse(
        "invalid_request",
        "The redirect URI is not registered for this client.",
      );
    }

    const config = yield* AppConfigService;
    if (parsed.data.resource !== config.mcpResource) {
      return oauthErrorResponse(
        "invalid_target",
        "The requested resource does not match this MCP server.",
      );
    }

    const scopeResult = yield* Effect.result(
      Effect.try({
        try: () => normalizeRequestedScopes(parsed.data.scope),
        catch: (error) =>
          new ScopeValidationError({
            message:
              error instanceof Error
                ? error.message
                : "The requested scopes are invalid.",
          }),
      }),
    );
    if (Result.isFailure(scopeResult)) {
      return oauthErrorResponse("invalid_scope", scopeResult.failure.message);
    }

    const identityResult = yield* Effect.result(
      getClerkIdentity(protectedAuth.userId),
    );
    if (Result.isFailure(identityResult)) {
      yield* Effect.logWarning("oauth.authorization.identity_denied").pipe(
        Effect.annotateLogs({
          identityError: identityResult.failure._tag,
          identityErrorMessage: identityResult.failure.message,
        }),
      );
      return redirectWithOAuthResult(
        parsed.data.redirect_uri,
        parsed.data.state,
        {
          error: "access_denied",
          description: "Sign in with an invited GitHub account to continue.",
        },
      );
    }
    const identity = identityResult.success;
    const isAdmin = config.adminGithubUsers.includes(identity.githubUsername);
    const isAllowlisted = config.allowedGithubUsers.includes(
      identity.githubUsername,
    );
    const userId = yield* Effect.sync(() => randomUUID()).pipe(
      Effect.withSpan("identity.user_id.generate"),
    );
    const appUser = yield* authorizeGithubIdentity(
      userId,
      identity.clerkUserId,
      identity.githubUsername,
      identity.githubUserId,
      isAdmin,
      isAllowlisted,
    );
    if (!appUser) {
      yield* Effect.logWarning("oauth.authorization.invite_required").pipe(
        Effect.annotateLogs({
          githubUsernameFingerprint: identity.githubUsernameFingerprint,
        }),
      );
      return redirectWithOAuthResult(
        parsed.data.redirect_uri,
        parsed.data.state,
        {
          error: "access_denied",
          description:
            "This GitHub user has not been invited to Bent Drive Copilot.",
        },
      );
    }

    const ticket = sealConsentTicket(
      {
        kind: "oauth_consent",
        clerkUserId: protectedAuth.userId,
        expiresAtEpoch: Math.floor(Date.now() / 1000) + consentTicketTtlSeconds,
        request: {
          clientId: parsed.data.client_id,
          redirectUri: parsed.data.redirect_uri,
          clientState: parsed.data.state,
          codeChallenge: parsed.data.code_challenge,
          resource: parsed.data.resource,
          scopes: scopeResult.success,
          userId: appUser.id,
        },
      },
      config,
    );
    yield* Effect.logInfo("oauth.authorization.consent_required").pipe(
      Effect.annotateLogs({
        clientId: parsed.data.client_id,
        scopes: scopeResult.success,
        userId: appUser.id,
      }),
    );
    const consentUrl = new URL("/oauth/consent", request.url);
    consentUrl.searchParams.set("ticket", ticket);
    return Response.redirect(consentUrl, 303);
  });

  return await runAppResponse("route.oauth.authorize", program, {
    "http.request.method": request.method,
  });
}

export async function POST(request: Request): Promise<Response> {
  const protectedAuth = await auth.protect();
  const program = Effect.gen(function* () {
    const config = yield* AppConfigService;
    if (!isSameOriginFormPost(request, config)) {
      return oauthErrorResponse(
        "invalid_request",
        "Submit the authorization decision from this site.",
        403,
      );
    }
    const formResult = yield* Effect.result(
      Effect.tryPromise({
        try: () => request.formData(),
        catch: () =>
          new ConsentTicketError({
            message: "The authorization decision could not be read.",
          }),
      }),
    );
    if (Result.isFailure(formResult)) {
      return oauthErrorResponse("invalid_request", formResult.failure.message);
    }
    const parsed = consentDecisionSchema.safeParse(
      Object.fromEntries(formResult.success),
    );
    if (!parsed.success) {
      return oauthErrorResponse(
        "invalid_request",
        "The authorization decision is incomplete or invalid.",
      );
    }
    if (
      !protectedAuth.sessionId ||
      !isValidConsentCsrfToken(
        parsed.data.csrf_token,
        parsed.data.ticket,
        protectedAuth.sessionId,
        config,
      )
    ) {
      return oauthErrorResponse(
        "invalid_request",
        "The authorization decision is not valid for this session. Start the connection again.",
        403,
      );
    }
    const ticketResult = yield* Effect.result(
      Effect.try({
        try: () => openConsentTicket(parsed.data.ticket, config),
        catch: (error) =>
          new ConsentTicketError({
            message:
              error instanceof Error && error.message.includes("expired")
                ? error.message
                : "The authorization request is invalid. Start the connection again.",
          }),
      }),
    );
    if (Result.isFailure(ticketResult)) {
      return oauthErrorResponse(
        "invalid_request",
        ticketResult.failure.message,
      );
    }
    const ticket = ticketResult.success;
    if (ticket.clerkUserId !== protectedAuth.userId) {
      return oauthErrorResponse(
        "invalid_request",
        "The authorization request belongs to a different account.",
        403,
      );
    }

    if (parsed.data.decision === "deny") {
      yield* Effect.logInfo("oauth.authorization.consent_denied").pipe(
        Effect.annotateLogs({
          clientId: ticket.request.clientId,
          userId: ticket.request.userId,
        }),
      );
      return redirectWithOAuthResult(
        ticket.request.redirectUri,
        ticket.request.clientState,
        {
          error: "access_denied",
          description: "The user denied the authorization request.",
        },
      );
    }

    const teslaUrl = buildTeslaAuthorizationUrl(
      {
        ...ticket.request,
        expiresAtEpoch: Math.floor(Date.now() / 1000) + 10 * 60,
      },
      config,
    );
    yield* Effect.logInfo("oauth.authorization.redirect_to_tesla").pipe(
      Effect.annotateLogs({
        clientId: ticket.request.clientId,
        scopes: ticket.request.scopes,
        userId: ticket.request.userId,
      }),
    );
    return Response.redirect(teslaUrl, 303);
  });

  return await runAppResponse("route.oauth.authorize.decision", program, {
    "http.request.method": request.method,
  });
}
