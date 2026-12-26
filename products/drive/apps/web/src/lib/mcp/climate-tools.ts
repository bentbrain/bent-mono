import { Effect } from "effect";
import { z } from "zod";

import { vinSchema } from "@bent-build/tesla-contracts";

import { commandGrantOf, sealCommandGrant } from "../climate/grant";
import {
  describeClimateRefusal,
  describeClimateRequest,
  describeClimateStatusFailure,
} from "../climate/messages";
import {
  climateActionSchema,
  climateStateSchema,
  createClimateRequest,
  getClimateRequest,
} from "../climate/signer";
import { recordClimateRequest } from "../db/climate";
import { climateRequestLimits, isWithinRateLimits } from "../db/rate-limits";
import { getOAuthClient } from "../db/store";
import { AppRuntime } from "../runtime";
import { climateScope } from "../scopes";
import { getTeslaCommandToken } from "../tesla";

import type { ClimateSigner } from "../climate/settings";
import type { ClimateRequest } from "../climate/signer";
import type { AppConfig } from "../config";
import type { SessionGrant } from "../db/session-record";
import type { AppServices } from "../runtime";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const securitySchemes = [{ type: "oauth2", scopes: [climateScope] }];

const requestOutput = z.object({
  request: z.object({
    reference: z.string(),
    action: climateActionSchema,
    temperatureC: z.number().nullable(),
    state: climateStateSchema,
    message: z.string(),
    approvalUrl: z.string().nullable(),
    checkUrl: z.string().nullable(),
    expiresAt: z.string(),
  }),
});

/**
 * Adds the tools for climate changes. The first one only asks: the change is
 * approved and sent on the signer, which neither tool can influence.
 */
export function registerClimateTools(
  server: McpServer,
  config: AppConfig,
  signer: ClimateSigner,
  session: SessionGrant,
): void {
  const requester = {
    userId: session.userId,
    connectionId: session.connectionId,
    clientId: session.clientId,
    grantId: session.familyId,
  };
  const commandsPage = `${config.appUrl}/commands`;

  const askConfig = {
    title: "Ask for a climate change",
    description:
      "Asks the car's owner to approve one climate change: set the cabin temperature, or turn Pet Mode (Dog Mode) on. Returns an approval link. Nothing reaches the car until the person opens the link and approves with their passkey. Always show them the link, and ask only when they want the change now. If a call fails, ask them before you repeat it. Pet Mode and other climate modes can only be turned off in the Tesla app or on the car's screen. Setting the temperature does not turn the climate system on.",
    inputSchema: {
      vin: vinSchema.describe("VIN returned by tesla_list_vehicles"),
      requestId: z
        .string()
        .regex(/^[\w-]{8,64}$/)
        .describe(
          "A new ID that you make up for each change. Repeating a call with the same ID returns the same request instead of making another.",
        ),
      action: climateActionSchema,
      temperatureC: z
        .number()
        .min(15)
        .max(28)
        .multipleOf(0.5)
        .optional()
        .describe(
          "Degrees Celsius from 15 to 28 in steps of 0.5. Only for set_cabin_temperature, which needs it.",
        ),
    },
    outputSchema: requestOutput,
    securitySchemes,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: { securitySchemes },
  };
  server.registerTool(
    "tesla_request_climate_change",
    askConfig,
    ({ vin, requestId, action, temperatureC }) => {
      const program = Effect.gen(function* () {
        const isTemperature = action === "set_cabin_temperature";
        if (isTemperature !== (temperatureC !== undefined)) {
          return failure(
            describeClimateRefusal("invalid_command", commandsPage),
          );
        }
        if (
          !(yield* isWithinRateLimits(climateRequestLimits(session.userId)))
        ) {
          return failure(describeClimateRefusal("limit_reached", commandsPage));
        }
        const grant = commandGrantOf(session, Math.floor(Date.now() / 1_000));
        const isRecorded = yield* recordClimateRequest(grant, {
          action,
          requestId,
          temperatureC: temperatureC?.toString() ?? null,
          vehicle: config.keys.fingerprint("vehicle", vin),
        });
        if (!isRecorded) {
          return failure("This connection has ended. Connect the app again.");
        }
        const client = yield* getOAuthClient(session.clientId);
        const tesla = yield* getTeslaCommandToken(session.connectionId);
        const request = yield* createClimateRequest(signer, {
          ...requester,
          clientName: client?.clientName ?? "Unnamed app",
          grantToken: sealCommandGrant(grant, config.keys),
          requestId,
          vin,
          action,
          ...(temperatureC === undefined
            ? {}
            : { temperatureTenthsC: Math.round(temperatureC * 10) }),
          teslaToken: tesla.accessToken,
          teslaTokenExpiresAt: Math.floor(tesla.expiresAtEpoch),
        });
        yield* Effect.logInfo("climate.request.created").pipe(
          Effect.annotateLogs({
            requestFingerprint: config.keys.fingerprint(
              "climate-request",
              request.reference,
            ),
            state: request.state,
          }),
        );
        return result(request);
      });
      return run(program, "tesla_request_climate_change", (error) =>
        describeFailure(error, commandsPage),
      );
    },
  );

  const statusConfig = {
    title: "Get a climate request's status",
    description:
      "Returns the state of a climate request that this connection made with tesla_request_climate_change. It changes nothing and cannot approve a request. Repeat its message to the person, and never ask for the same change again without their word.",
    inputSchema: {
      reference: z
        .string()
        .regex(/^[\w-]{16,64}$/)
        .describe("Reference returned by tesla_request_climate_change"),
    },
    outputSchema: requestOutput,
    securitySchemes,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    _meta: { securitySchemes },
  };
  server.registerTool(
    "tesla_get_climate_request",
    statusConfig,
    ({ reference }) => {
      const program = Effect.gen(function* () {
        if (
          !(yield* isWithinRateLimits(climateRequestLimits(session.userId)))
        ) {
          return failure(describeClimateRefusal("limit_reached", commandsPage));
        }
        return result(
          yield* getClimateRequest(signer, { ...requester, reference }),
        );
      });
      return run(program, "tesla_get_climate_request", (error) =>
        describeClimateStatusFailure("code" in error ? String(error.code) : ""),
      );
    },
  );

  function run<E extends { _tag: string }>(
    program: Effect.Effect<CallToolResult, E, AppServices>,
    toolName: string,
    describe: (error: E) => string,
  ): Promise<CallToolResult> {
    return AppRuntime.runPromise(
      program.pipe(
        Effect.catch((error) =>
          Effect.logError("mcp.tool.failed").pipe(
            Effect.annotateLogs({
              errorTag: error._tag,
              errorCode: "code" in error ? String(error.code) : "",
            }),
            Effect.as(failure(describe(error))),
          ),
        ),
        Effect.annotateLogs({
          connectionId: session.connectionId,
          toolName,
        }),
        Effect.withSpan(`mcp.tool.${toolName}`),
      ),
    );
  }
}

function describeFailure(
  error: { _tag: string; code?: unknown },
  commandsPage: string,
): string {
  switch (error._tag) {
    case "ClimateSignerError":
      return describeClimateRefusal(String(error.code), commandsPage);
    case "TeslaCommandScopeError":
      return "Tesla has not allowed climate changes for this connection. Connect the app again and allow them.";
    case "TeslaConnectionNotFoundError":
      return "This connection has ended. Connect the app again.";
    default:
      return "The climate request could not be made. No change was approved or sent by this call.";
  }
}

function result(request: ClimateRequest): CallToolResult {
  const structuredContent = {
    request: {
      reference: request.reference,
      action: request.action,
      temperatureC:
        request.temperatureTenthsC === undefined
          ? null
          : request.temperatureTenthsC / 10,
      state: request.state,
      message: describeClimateRequest(request),
      approvalUrl: request.approvalUrl ?? null,
      checkUrl: request.clearUrl ?? null,
      expiresAt: request.expiresAt.toISOString(),
    },
  };
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}

function failure(message: string): CallToolResult {
  return {
    content: [{ type: "text", text: message }],
    structuredContent: { error: message },
    isError: true,
  };
}
