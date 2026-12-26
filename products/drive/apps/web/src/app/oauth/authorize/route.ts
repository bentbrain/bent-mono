import { randomUUID } from "node:crypto";

import { auth } from "@clerk/nextjs/server";
import { Data, Effect, Result } from "effect";

import type { ClimateSigner } from "@/lib/climate/settings";
import { getClimateEligibility } from "@/lib/climate/signer";
import { AppConfigService } from "@/lib/config";
import { startTeslaSignIn } from "@/lib/db/connections";
import { authorizeGithubIdentity, getOAuthClient } from "@/lib/db/store";
import { getClerkIdentity } from "@/lib/identity";
import {
  authorizationRequestSchema,
  buildTeslaAuthorizationUrl,
  consentDecisionSchema,
  consentTicketTtlSeconds,
  createBrowserBinding,
  hasDuplicateParameters,
  isAllowedOAuthRedirect,
  isSameOriginFormPost,
  isValidConsentCsrfToken,
  normalizeRequestedScopes,
  oauthErrorResponse,
  openConsentTicket,
  redirectWithOAuthResult,
  sealConsentTicket,
  teslaSignInTtlSeconds,
  withCookie,
} from "@/lib/oauth";
import { readRequestForm } from "@/lib/request-body";
import { runAppResponse } from "@/lib/runtime";
import {
  climateScope,
  hasScope,
  offeredScopes,
  withoutScope,
} from "@/lib/scopes";

export const runtime = "nodejs";

class ScopeValidationError extends Data.TaggedError("ScopeValidationError")<{
  message: string;
}> {}

class ConsentTicketError extends Data.TaggedError("ConsentTicketError")<{
  message: string;
}> {}

// Without a clear answer from the signer, the person connects read-only.
const isClimatePermitted = (signer: ClimateSigner, userId: string) =>
  getClimateEligibility(signer, userId).pipe(
    Effect.map(({ permitted }) => permitted),
    Effect.catch((error) =>
      Effect.logWarning("oauth.authorization.climate_unavailable").pipe(
        Effect.annotateLogs({ errorCode: error.code }),
        Effect.as(false),
      ),
    ),
  );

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
    const config = yield* AppConfigService;
    if (
      !client.redirectUris.includes(parsed.data.redirect_uri) ||
      !isAllowedOAuthRedirect(
        parsed.data.redirect_uri,
        config.allowLocalOAuthRedirects,
      )
    ) {
      return oauthErrorResponse(
        "invalid_request",
        "The redirect URI is not registered for this client.",
      );
    }

    if (parsed.data.resource !== config.mcpResource) {
      return oauthErrorResponse(
        "invalid_target",
        "The requested resource does not match this MCP server.",
      );
    }

    const scopeResult = yield* Effect.result(
      Effect.try({
        try: () =>
          normalizeRequestedScopes(parsed.data.scope, offeredScopes(config)),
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
          description:
            "Sign in with one verified, invited GitHub account to continue.",
        },
      );
    }
    const identity = identityResult.success;
    const userId = yield* Effect.sync(() => randomUUID()).pipe(
      Effect.withSpan("identity.user_id.generate"),
    );
    const authorization = yield* authorizeGithubIdentity(
      userId,
      identity,
      config.accessPolicy,
    );
    if (authorization.status !== "authorized") {
      yield* Effect.logWarning("oauth.authorization.member_denied").pipe(
        Effect.annotateLogs({
          githubAccountFingerprint: identity.githubAccountFingerprint,
          reason: authorization.status,
        }),
      );
      return redirectWithOAuthResult(
        parsed.data.redirect_uri,
        parsed.data.state,
        {
          error: "access_denied",
          description:
            authorization.status === "identity_conflict"
              ? "This sign-in does not match the GitHub account on record. Use the GitHub account you first connected with. If you already do, ask the administrator to revoke and re-invite you."
              : "This GitHub user has not been invited to Bent Drive Copilot.",
        },
      );
    }
    const appUser = authorization.user;
    const scopes =
      config.climateSigner &&
      hasScope(scopeResult.success, climateScope) &&
      !(yield* isClimatePermitted(config.climateSigner, appUser.id))
        ? withoutScope(scopeResult.success, climateScope)
        : scopeResult.success;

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
          scopes,
          userId: appUser.id,
          userGeneration: appUser.authorizationGeneration,
        },
      },
      config,
    );
    yield* Effect.logInfo("oauth.authorization.consent_required").pipe(
      Effect.annotateLogs({
        clientId: parsed.data.client_id,
        scopes,
        userId: appUser.id,
      }),
    );
    const consentUrl = new URL("/oauth/consent", config.appUrl);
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
    const formResult = yield* Effect.result(readRequestForm(request, 32_768));
    if (Result.isFailure(formResult)) {
      return oauthErrorResponse(
        "invalid_request",
        "The authorization decision could not be read.",
        formResult.failure.reason === "too_large" ? 413 : 400,
      );
    }
    const parsed = consentDecisionSchema.safeParse(formResult.success);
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

    // Climate changes need their own tick on the consent page.
    const scopes =
      config.climateSigner && parsed.data.climate === "on"
        ? ticket.request.scopes
        : withoutScope(ticket.request.scopes, climateScope);
    const browser = createBrowserBinding();
    const signInId = randomUUID();
    const expiresAtEpoch =
      Math.floor(Date.now() / 1000) + teslaSignInTtlSeconds;
    yield* startTeslaSignIn(
      signInId,
      ticket.request.userId,
      ticket.request.clientId,
      expiresAtEpoch,
    );
    const teslaUrl = buildTeslaAuthorizationUrl(
      {
        ...ticket.request,
        scopes,
        clerkUserId: ticket.clerkUserId,
        clerkSessionId: protectedAuth.sessionId,
        browserSecretHash: browser.browserSecretHash,
        signInId,
        expiresAtEpoch,
      },
      config,
    );
    yield* Effect.logInfo("oauth.authorization.redirect_to_tesla").pipe(
      Effect.annotateLogs({
        clientId: ticket.request.clientId,
        scopes,
        userId: ticket.request.userId,
      }),
    );
    return withCookie(Response.redirect(teslaUrl, 303), browser.cookie);
  });

  return await runAppResponse("route.oauth.authorize.decision", program, {
    "http.request.method": request.method,
  });
}
