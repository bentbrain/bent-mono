import { randomUUID } from "node:crypto";

import { auth } from "@clerk/nextjs/server";
import { Data, Effect, Result } from "effect";

import { AppConfigService } from "@/lib/config";
import { hashToken, randomToken } from "@/lib/crypto";
import {
  completeTeslaAuthorization,
  redeemTeslaSignIn,
} from "@/lib/db/connections";
import {
  expiredBrowserCookie,
  hasDuplicateParameters,
  isBoundToBrowser,
  oauthErrorResponse,
  openAuthorizeState,
  redirectWithOAuthResult,
  withCookie,
} from "@/lib/oauth";
import { runAppResponse } from "@/lib/runtime";
import {
  climateScope,
  climateSessionTtlSeconds,
  hasScope,
  teslaCommandScope,
  teslaScopesFor,
  withoutScope,
} from "@/lib/scopes";
import { exchangeTeslaAuthorizationCode } from "@/lib/tesla";

export const runtime = "nodejs";

class CallbackStateError extends Data.TaggedError("CallbackStateError")<{
  message: string;
}> {}

class CallbackSessionError extends Data.TaggedError("CallbackSessionError")<{
  message: string;
}> {}

class MemberInactiveError extends Data.TaggedError("MemberInactiveError")<{
  message: string;
}> {}

class MissingTeslaCodeError extends Data.TaggedError("MissingTeslaCodeError")<{
  message: string;
}> {}

class AuthorizationCodeGenerationError extends Data.TaggedError(
  "AuthorizationCodeGenerationError",
)<{ message: string }> {}

export async function GET(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const expiredCookies: string[] = [];
  const program = Effect.gen(function* () {
    const config = yield* AppConfigService;
    const stateResult = yield* Effect.result(
      Effect.try({
        try: () => {
          if (hasDuplicateParameters(searchParams)) {
            throw new Error("Callback parameters must not be repeated.");
          }
          return openAuthorizeState(searchParams.get("state") ?? "", config);
        },
        catch: (error) =>
          new CallbackStateError({
            message: error instanceof Error ? error.message : String(error),
          }),
      }).pipe(Effect.withSpan("oauth.callback.open_state")),
    );
    if (Result.isFailure(stateResult)) {
      return oauthErrorResponse(
        "invalid_state",
        "The Tesla sign-in response is invalid or expired. Start the connection again.",
      );
    }
    const state = stateResult.success;
    expiredCookies.push(expiredBrowserCookie(state));

    // The browser and session that approved the consent page must also be the
    // ones that return from Tesla.
    const session = yield* Effect.tryPromise({
      try: () => auth(),
      catch: () =>
        new CallbackSessionError({ message: "Could not read the session." }),
    });
    if (
      !isBoundToBrowser(request, state) ||
      session.userId !== state.clerkUserId ||
      session.sessionId !== state.clerkSessionId
    ) {
      yield* Effect.logWarning("oauth.callback.browser_mismatch").pipe(
        Effect.annotateLogs({ clientId: state.clientId }),
      );
      return oauthErrorResponse(
        "invalid_state",
        "Finish the Tesla sign-in in the browser and account that started it. Start the connection again.",
        403,
      );
    }

    const member = {
      userId: state.userId,
      clerkUserId: state.clerkUserId,
      userGeneration: state.userGeneration,
    };
    const signIn = yield* redeemTeslaSignIn(state.signInId, member);
    if (signIn === "used") {
      return oauthErrorResponse(
        "invalid_state",
        "This Tesla sign-in was already used. Start the connection again.",
      );
    }

    if (searchParams.has("error")) {
      return redirectWithOAuthResult(state.redirectUri, state.clientState, {
        error: "access_denied",
        description: "Tesla did not grant access.",
      });
    }
    const completion = Effect.gen(function* () {
      const memberInactive = new MemberInactiveError({
        message: "The member no longer has access.",
      });
      if (signIn === "inactive") {
        return yield* Effect.fail(memberInactive);
      }
      const code = searchParams.get("code");
      if (!code) {
        return yield* Effect.fail(
          new MissingTeslaCodeError({
            message: "Tesla did not return an authorization code.",
          }),
        );
      }
      const connection = yield* exchangeTeslaAuthorizationCode(
        code,
        state.userId,
        teslaScopesFor(state.scopes, config),
      );
      // Tesla lets the person leave out a permission on its own page.
      const scopes = hasScope(connection.scopes, teslaCommandScope)
        ? state.scopes
        : withoutScope(state.scopes, climateScope);
      const sessionTtlSeconds = hasScope(scopes, climateScope)
        ? Math.min(config.mcpSessionTtlSeconds, climateSessionTtlSeconds)
        : config.mcpSessionTtlSeconds;
      const authorizationCode = yield* Effect.try({
        try: () => randomToken("tbc_code_"),
        catch: (error) =>
          new AuthorizationCodeGenerationError({
            message:
              error instanceof Error
                ? error.message
                : "Could not generate an OAuth code.",
          }),
      }).pipe(Effect.withSpan("oauth.callback.generate_code"));
      const nowEpoch = Math.floor(Date.now() / 1000);
      const completed = yield* completeTeslaAuthorization(
        connection,
        member,
        hashToken(authorizationCode),
        {
          clientId: state.clientId,
          redirectUri: state.redirectUri,
          resource: state.resource,
          scopes,
          codeChallenge: state.codeChallenge,
          familyId: randomUUID(),
          expiresAtEpoch: nowEpoch + 5 * 60,
          sessionExpiresAtEpoch: nowEpoch + sessionTtlSeconds,
        },
      );
      if (!completed) {
        return yield* Effect.fail(memberInactive);
      }
      return { connectionId: connection.id, authorizationCode };
    });

    const completionResult = yield* Effect.result(completion);
    if (Result.isFailure(completionResult)) {
      yield* Effect.logError("oauth.callback.failed").pipe(
        Effect.annotateLogs({
          clientId: state.clientId,
          errorTag: completionResult.failure._tag,
        }),
      );
      return redirectWithOAuthResult(
        state.redirectUri,
        state.clientState,
        completionResult.failure._tag === "MemberInactiveError"
          ? {
              error: "access_denied",
              description: "This account no longer has access.",
            }
          : {
              error: "server_error",
              description:
                "Bent Drive Copilot could not complete the Tesla connection.",
            },
      );
    }

    yield* Effect.logInfo("oauth.callback.completed").pipe(
      Effect.annotateLogs({
        clientId: state.clientId,
        connectionId: completionResult.success.connectionId,
      }),
    );
    return redirectWithOAuthResult(state.redirectUri, state.clientState, {
      code: completionResult.success.authorizationCode,
    });
  });

  const response = await runAppResponse("route.tesla.callback", program, {
    "http.request.method": request.method,
  });
  return expiredCookies.reduce(withCookie, response);
}
