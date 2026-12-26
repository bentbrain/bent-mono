import { z } from "zod";

import { constantTimeEqual, hashToken, randomToken } from "./crypto";
import { climateScope, readScope, teslaScopesFor } from "./scopes";

import type { AppConfig } from "./config";

const authorizationDetailsSchema = z.object({
  clientId: z.string().min(1),
  redirectUri: z.string().url(),
  clientState: z.string().min(1),
  codeChallenge: z.string().min(43).max(128),
  resource: z.string().url(),
  scopes: z.string().min(1),
  userId: z.string().uuid(),
  /** Changes when access is revoked, which ends every pending request. */
  userGeneration: z.number().int().positive(),
});

const authorizeStateSchema = authorizationDetailsSchema.extend({
  /** The Clerk user and session that approved the consent page. */
  clerkUserId: z.string().min(1),
  clerkSessionId: z.string().min(1),
  /** Hash of the secret held in the approving browser's cookie. */
  browserSecretHash: z.string().min(1),
  /** The recorded sign-in, which the callback uses up. */
  signInId: z.string().min(1),
  expiresAtEpoch: z.number().int().positive(),
});

export const dynamicClientRegistrationSchema = z.object({
  redirect_uris: z.array(z.string().url()).min(1).max(10),
  client_name: z.string().min(1).max(120).optional(),
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

export const authorizationRequestSchema = z.object({
  response_type: z.literal("code"),
  client_id: z.string().min(1),
  redirect_uri: z.string().url(),
  state: z.string().min(1),
  code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.literal("S256"),
  resource: z.string().url(),
  scope: z.string().optional(),
});

export type AuthorizeState = z.infer<typeof authorizeStateSchema>;

const consentTicketSchema = z.object({
  kind: z.literal("oauth_consent"),
  clerkUserId: z.string().min(1),
  expiresAtEpoch: z.number().int().positive(),
  request: authorizationDetailsSchema,
});

export type ConsentTicket = z.infer<typeof consentTicketSchema>;

export const consentTicketTtlSeconds = 10 * 60;
export const teslaSignInTtlSeconds = 10 * 60;

export const consentDecisionSchema = z.object({
  ticket: z.string().min(1).max(16_384),
  csrf_token: z.string().min(1).max(256),
  decision: z.enum(["approve", "deny"]),
  /** The checkbox for climate changes, which starts empty. */
  climate: z.literal("on").optional(),
});

const supportedScopes: readonly string[] = [readScope, climateScope];

/**
 * Checks the scopes an app asked for. Those that are not offered to this
 * person now are left out.
 */
export function normalizeRequestedScopes(
  requested: string | undefined,
  offered: readonly string[],
): string {
  const scopes = requested
    ? requested
        .split(/\s+/)
        .map((scope) => scope.trim())
        .filter(Boolean)
    : [readScope];
  const uniqueScopes = [...new Set(scopes)];
  if (
    uniqueScopes.length === 0 ||
    uniqueScopes.some((scope) => !supportedScopes.includes(scope))
  ) {
    throw new Error("The request includes an unsupported scope.");
  }
  if (!uniqueScopes.includes(readScope)) {
    throw new Error("The tesla.read scope is required.");
  }
  return uniqueScopes.filter((scope) => offered.includes(scope)).join(" ");
}

export function hasDuplicateParameters(
  parameters: URLSearchParams,
  allowedIdenticalParameters: readonly string[] = [],
): boolean {
  const values = new Map<string, string>();
  for (const [name, value] of parameters) {
    const previous = values.get(name);
    if (previous === undefined) {
      values.set(name, value);
      continue;
    }
    if (!allowedIdenticalParameters.includes(name) || previous !== value) {
      return true;
    }
  }
  return false;
}

/**
 * ChatGPT gives each connector its own callback under this path, so a new
 * connection with the same callback replaces the old one. Its older shared
 * callback says nothing about which connector is returning.
 */
export function identifiesOneConnector(redirectUri: string): boolean {
  return new URL(redirectUri).pathname.startsWith("/connector/oauth/");
}

export function isAllowedOAuthRedirect(
  uri: string,
  allowLocal: boolean,
): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }

  if (url.origin === "https://chatgpt.com") {
    return (
      url.pathname.startsWith("/connector/oauth/") ||
      url.pathname === "/connector_platform_oauth_redirect"
    );
  }

  if (!allowLocal) {
    return false;
  }
  const localHosts: readonly string[] = ["localhost", "127.0.0.1", "::1"];
  return (
    localHosts.includes(url.hostname) &&
    (url.protocol === "http:" || url.protocol === "https:")
  );
}

function sealAuthorizeState(state: AuthorizeState, config: AppConfig): string {
  return config.keys.seal(
    "tesla-sign-in-state",
    [],
    JSON.stringify(authorizeStateSchema.parse(state)),
  );
}

export function openAuthorizeState(
  value: string,
  config: AppConfig,
  nowEpoch = Date.now() / 1000,
): AuthorizeState {
  const plaintext = config.keys.open("tesla-sign-in-state", [], value);
  const parsedJson: unknown = JSON.parse(plaintext);
  const state = authorizeStateSchema.parse(parsedJson);
  if (state.expiresAtEpoch <= nowEpoch) {
    throw new Error(
      "The authorization request expired. Start the connection again.",
    );
  }
  return state;
}

export function sealConsentTicket(
  ticket: ConsentTicket,
  config: AppConfig,
): string {
  return config.keys.seal(
    "consent-ticket",
    [],
    JSON.stringify(consentTicketSchema.parse(ticket)),
  );
}

export function openConsentTicket(
  value: string,
  config: AppConfig,
  nowEpoch = Date.now() / 1000,
): ConsentTicket {
  const plaintext = config.keys.open("consent-ticket", [], value);
  const parsedJson: unknown = JSON.parse(plaintext);
  const ticket = consentTicketSchema.parse(parsedJson);
  if (ticket.expiresAtEpoch <= nowEpoch) {
    throw new Error(
      "The authorization request expired. Start the connection again.",
    );
  }
  return ticket;
}

export function consentCsrfToken(
  sealedTicket: string,
  sessionId: string,
  config: AppConfig,
): string {
  return config.keys.sign("consent-csrf", [sessionId, hashToken(sealedTicket)]);
}

export function isValidConsentCsrfToken(
  token: string,
  sealedTicket: string,
  sessionId: string,
  config: AppConfig,
): boolean {
  return config.keys.verify(
    "consent-csrf",
    [sessionId, hashToken(sealedTicket)],
    token,
  );
}

export function isSameOriginFormPost(
  request: Request,
  config: AppConfig,
): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin") {
    return false;
  }
  const origin = request.headers.get("origin");
  if (!origin) {
    return false;
  }
  return (
    origin === new URL(request.url).origin ||
    origin === new URL(config.appUrl).origin
  );
}

const browserCookieAttributes = "Path=/; Secure; HttpOnly; SameSite=Lax";

// Each sign-in has its own cookie, so two open tabs do not affect each other.
function browserCookieName(browserSecretHash: string): string {
  return `__Host-bent-drive-tesla-${browserSecretHash.slice(0, 16)}`;
}

/**
 * Ties the Tesla sign-in to one browser. The browser keeps the secret in a
 * cookie, and the sealed state carries only its hash.
 */
export function createBrowserBinding(): {
  browserSecretHash: string;
  cookie: string;
} {
  const secret = randomToken("");
  const browserSecretHash = hashToken(secret);
  return {
    browserSecretHash,
    cookie: `${browserCookieName(browserSecretHash)}=${secret}; Max-Age=${teslaSignInTtlSeconds}; ${browserCookieAttributes}`,
  };
}

export function expiredBrowserCookie(state: AuthorizeState): string {
  return `${browserCookieName(state.browserSecretHash)}=; Max-Age=0; ${browserCookieAttributes}`;
}

export function isBoundToBrowser(
  request: Request,
  state: AuthorizeState,
): boolean {
  const prefix = `${browserCookieName(state.browserSecretHash)}=`;
  const secrets = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(prefix))
    .map((cookie) => cookie.slice(prefix.length));
  const [secret] = secrets;
  return (
    secrets.length === 1 &&
    secret !== undefined &&
    constantTimeEqual(hashToken(secret), state.browserSecretHash)
  );
}

export function withCookie(response: Response, cookie: string): Response {
  const headers = new Headers(response.headers);
  headers.append("set-cookie", cookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function buildTeslaAuthorizationUrl(
  state: AuthorizeState,
  config: AppConfig,
): URL {
  const teslaState = sealAuthorizeState(state, config);
  const url = new URL(config.teslaAuthorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.teslaClientId,
    redirect_uri: config.teslaRedirectUri,
    scope: teslaScopesFor(state.scopes, config),
    state: teslaState,
    nonce: randomToken("nonce_"),
    locale: "en-AU",
    prompt_missing_scopes: "true",
    require_requested_scopes: "true",
  }).toString();
  return url;
}

export function oauthErrorResponse(
  error: string,
  description: string,
  status = 400,
): Response {
  return Response.json(
    { error, error_description: description },
    {
      status,
      headers: {
        "cache-control": "no-store",
        pragma: "no-cache",
      },
    },
  );
}

export function redirectWithOAuthResult(
  redirectUri: string,
  state: string,
  result: { code: string } | { error: string; description: string },
): Response {
  const url = new URL(redirectUri);
  url.searchParams.set("state", state);
  if ("code" in result) {
    url.searchParams.set("code", result.code);
  } else {
    url.searchParams.set("error", result.error);
    url.searchParams.set("error_description", result.description);
  }
  return Response.redirect(url, 303);
}
