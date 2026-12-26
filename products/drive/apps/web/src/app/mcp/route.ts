import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Data, Effect, Result } from "effect";

import type { AppConfig } from "@/lib/config";
import { AppConfigService } from "@/lib/config";
import { hashToken } from "@/lib/crypto";
import { getAccessSession } from "@/lib/db/sessions";
import { createHostedMcpServer } from "@/lib/mcp/server";
import { readRequestText } from "@/lib/request-body";
import { runAppResponse } from "@/lib/runtime";
import { readScope } from "@/lib/scopes";

export const runtime = "nodejs";
export const maxDuration = 30;

class McpTransportError extends Data.TaggedError("McpTransportError")<{
  operation: "connect" | "handle" | "close";
  message: string;
}> {}

class McpMessageError extends Data.TaggedError("McpMessageError")<{
  code: number;
  message: string;
  status: number;
}> {}

const maxMcpMessageBytes = 262_144;

// Each POST carries one JSON-RPC message, so one request leads to at most one
// tool call.
const readMcpMessage = (request: Request) =>
  Effect.gen(function* () {
    if (request.method !== "POST") {
      return undefined;
    }
    const text = yield* readRequestText(request, maxMcpMessageBytes).pipe(
      Effect.mapError(({ reason }) =>
        reason === "too_large"
          ? new McpMessageError({
              code: -32_600,
              message: "The request body is too large.",
              status: 413,
            })
          : new McpMessageError({
              code: -32_700,
              message: "The request body could not be read.",
              status: 400,
            }),
      ),
    );
    const message = yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: () =>
        new McpMessageError({
          code: -32_700,
          message: "The request body must be valid JSON.",
          status: 400,
        }),
    });
    if (Array.isArray(message)) {
      return yield* Effect.fail(
        new McpMessageError({
          code: -32_600,
          message: "Send one JSON-RPC message per request.",
          status: 400,
        }),
      );
    }
    return message;
  }).pipe(Effect.withSpan("mcp.request.read_message"));

export function OPTIONS(request: Request): Promise<Response> {
  const program = AppConfigService.pipe(
    Effect.map((config) => {
      const origin = request.headers.get("origin");
      if (!isAllowedOrigin(origin, config)) {
        return Response.json({ error: "invalid_origin" }, { status: 403 });
      }
      return withCors(new Response(null, { status: 204 }), origin);
    }),
  );
  return runAppResponse("route.mcp.options", program, {
    "http.request.method": request.method,
  });
}

export function GET(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export function POST(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export function DELETE(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

function handleMcpRequest(request: Request): Promise<Response> {
  const program = Effect.gen(function* () {
    const config = yield* AppConfigService;
    const origin = request.headers.get("origin");
    if (!isAllowedOrigin(origin, config)) {
      return Response.json(
        {
          error: "invalid_origin",
          error_description: "This browser origin is not allowed.",
        },
        { status: 403, headers: { "cache-control": "no-store" } },
      );
    }
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ")) {
      return unauthorized(config, origin, "Authentication is required.");
    }
    const accessToken = authorization.slice("Bearer ".length).trim();
    if (!accessToken) {
      return unauthorized(config, origin, "The bearer token is empty.");
    }

    const session = yield* getAccessSession(hashToken(accessToken));
    if (session?.resource !== config.mcpResource) {
      return unauthorized(
        config,
        origin,
        "The bearer token is invalid or expired.",
      );
    }
    const scopes = session.scopes.split(/\s+/).filter(Boolean);
    if (!scopes.includes(readScope)) {
      return unauthorized(
        config,
        origin,
        "The tesla.read scope is required.",
        "insufficient_scope",
        403,
      );
    }

    const messageResult = yield* Effect.result(readMcpMessage(request));
    if (Result.isFailure(messageResult)) {
      const { code, message, status } = messageResult.failure;
      return withCors(
        Response.json(
          { jsonrpc: "2.0", error: { code, message }, id: null },
          { status, headers: { "cache-control": "no-store" } },
        ),
        origin,
      );
    }
    const parsedBody = messageResult.success;

    const response = yield* Effect.acquireUseRelease(
      Effect.gen(function* () {
        const server = createHostedMcpServer(config, session);
        const transport = new WebStandardStreamableHTTPServerTransport({
          enableJsonResponse: true,
        });
        yield* Effect.tryPromise({
          try: () => server.connect(transport),
          catch: (error) =>
            new McpTransportError({
              operation: "connect",
              message:
                error instanceof Error
                  ? error.message
                  : "Could not connect MCP transport.",
            }),
        });
        return { server, transport };
      }),
      ({ transport }) =>
        Effect.tryPromise({
          try: () =>
            transport.handleRequest(request, {
              ...(parsedBody === undefined ? {} : { parsedBody }),
              authInfo: {
                token: accessToken,
                clientId: session.clientId,
                scopes,
                expiresAt: Math.floor(session.expiresAtEpoch),
                resource: new URL(session.resource),
                extra: { connectionId: session.connectionId },
              },
            }),
          catch: (error) =>
            new McpTransportError({
              operation: "handle",
              message:
                error instanceof Error
                  ? error.message
                  : "MCP request handling failed.",
            }),
        }),
      ({ server }) =>
        Effect.tryPromise({
          try: () => server.close(),
          catch: (error) =>
            new McpTransportError({
              operation: "close",
              message:
                error instanceof Error
                  ? error.message
                  : "MCP server cleanup failed.",
            }),
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("mcp.server.close_failed", error),
          ),
        ),
    );
    yield* Effect.logInfo("mcp.request.complete").pipe(
      Effect.annotateLogs({
        clientId: session.clientId,
        connectionId: session.connectionId,
      }),
    );
    return withCors(response, origin);
  });

  return runAppResponse("route.mcp.request", program, {
    "http.request.method": request.method,
    "url.path": "/mcp",
  });
}

function unauthorized(
  config: AppConfig,
  origin: string | null,
  description: string,
  error = "invalid_token",
  status = 401,
): Response {
  const scope = error === "insufficient_scope" ? ', scope="tesla.read"' : "";
  return withCors(
    new Response(JSON.stringify({ error, error_description: description }), {
      status,
      headers: {
        "content-type": "application/json",
        "www-authenticate": `Bearer resource_metadata="${config.protectedResourceMetadataUrl}", error="${error}", error_description="${description}"${scope}`,
        "cache-control": "no-store",
      },
    }),
    origin,
  );
}

function withCors(response: Response, origin: string | null): Response {
  const headers = new Headers(response.headers);
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.append("vary", "Origin");
  }
  headers.set("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
  headers.set(
    "access-control-allow-headers",
    "authorization, content-type, mcp-protocol-version, mcp-session-id",
  );
  headers.set(
    "access-control-expose-headers",
    "mcp-session-id, www-authenticate",
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isAllowedOrigin(origin: string | null, config: AppConfig): boolean {
  if (!origin) {
    return true;
  }
  const allowedOrigins = new Set([
    new URL(config.appUrl).origin,
    "https://chatgpt.com",
    "https://chat.openai.com",
    "https://platform.openai.com",
  ]);
  return allowedOrigins.has(origin);
}
