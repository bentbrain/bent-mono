import { randomUUID } from "node:crypto";

import { Data, Effect } from "effect";
import { z } from "zod";

import {
  normalizeChargingState,
  normalizeVehicleState,
  vehicleDisplayName,
  vinSchema,
} from "@bent-build/tesla-contracts";
import type {
  VehicleStatus as TeslaVehicleStatus,
  VehicleSummary as TeslaVehicleSummary,
} from "@bent-build/tesla-contracts";

import { AppConfigService, reveal } from "./config";
import {
  claimTeslaRefresh,
  getTeslaConnection,
  releaseTeslaRefresh,
  updateTeslaConnectionTokens,
} from "./db/connections";
import { isWithinRateLimits, vehicleRequestLimits } from "./db/rate-limits";
import { hasScope, teslaCommandScope } from "./scopes";

import type { KeyPurpose } from "./crypto";
import type { TeslaConnection } from "./db/connections";

// Covers connecting, waiting and reading the whole response.
const teslaRequestTimeoutMs = 8_000;

// How long a request waits for another one to finish the token refresh.
const refreshWaitMs = 9_000;

// The signer asks for at least three minutes.
const commandTokenSeconds = 4 * 60;

const teslaTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
});

const vehiclesResponseSchema = z.object({
  response: z.array(
    z.object({
      vin: vinSchema,
      display_name: z.string().nullable().optional(),
      state: z.string().optional(),
    }),
  ),
});

const vehicleDataResponseSchema = z.object({
  response: z.object({
    vin: vinSchema,
    display_name: z.string().nullable().optional(),
    state: z.string().optional(),
    charge_state: z
      .object({
        battery_level: z.number().optional(),
        battery_range: z.number().optional(),
        charging_state: z.string().nullable().optional(),
        charge_limit_soc: z.number().optional(),
      })
      .optional(),
    climate_state: z
      .object({
        inside_temp: z.number().optional(),
        is_climate_on: z.boolean().optional(),
      })
      .optional(),
    vehicle_state: z
      .object({
        locked: z.boolean().optional(),
        sentry_mode: z.boolean().optional(),
      })
      .optional(),
  }),
});

class TeslaRequestError extends Data.TaggedError("TeslaRequestError")<{
  operation: string;
  message: string;
}> {}

class TeslaHttpError extends Data.TaggedError("TeslaHttpError")<{
  operation: string;
  status: number;
}> {}

class TeslaResponseDecodeError extends Data.TaggedError(
  "TeslaResponseDecodeError",
)<{
  operation: string;
  message: string;
}> {}

class TeslaConnectionNotFoundError extends Data.TaggedError(
  "TeslaConnectionNotFoundError",
)<{
  connectionId: string;
  message: string;
}> {}

class TeslaPersistenceError extends Data.TaggedError("TeslaPersistenceError")<{
  operation: string;
  message: string;
}> {}

class VehicleRateLimitError extends Data.TaggedError("VehicleRateLimitError")<{
  message: string;
}> {}

class TeslaCommandScopeError extends Data.TaggedError(
  "TeslaCommandScopeError",
)<{
  message: string;
}> {}

class TeslaTokenCryptoError extends Data.TaggedError("TeslaTokenCryptoError")<{
  operation: string;
  message: string;
}> {}

export const exchangeTeslaAuthorizationCode = (
  code: string,
  userId: string,
  scopes: string,
) =>
  Effect.gen(function* () {
    const config = yield* AppConfigService;
    const token = yield* requestTeslaToken(
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.teslaClientId,
        client_secret: reveal(config.teslaClientSecret),
        code,
        audience: config.teslaFleetApiBaseUrl,
        redirect_uri: config.teslaRedirectUri,
        scope: scopes,
      }),
      "authorization_code",
    );
    const connectionId = yield* makeConnectionId;
    const nowEpoch = yield* currentEpochSeconds;
    const owner = { id: connectionId, userId };
    const connection = {
      ...owner,
      accessTokenEncrypted: yield* encryptToken(
        "tesla-access-token",
        owner,
        token.access_token,
      ),
      refreshTokenEncrypted: yield* encryptToken(
        "tesla-refresh-token",
        owner,
        token.refresh_token,
      ),
      tokenVersion: 1,
      scopes: token.scope ?? scopes,
      expiresAtEpoch: nowEpoch + token.expires_in,
    } satisfies TeslaConnection;
    return connection;
  }).pipe(
    Effect.annotateSpans({ "tesla.oauth.grant_type": "authorization_code" }),
    Effect.withSpan("tesla.oauth.exchange_authorization_code"),
  );

export const listTeslaVehicles = (connectionId: string) =>
  Effect.gen(function* () {
    const body = yield* requestFleetApi(
      connectionId,
      "/api/1/vehicles",
      "vehicles.list",
    );
    const parsed = yield* decodeResponse(
      vehiclesResponseSchema,
      body,
      "vehicles.list",
    );
    return parsed.response.map(
      (vehicle) =>
        ({
          vin: vehicle.vin,
          displayName: vehicleDisplayName(vehicle.display_name, vehicle.vin),
          state: normalizeVehicleState(vehicle.state),
        }) satisfies TeslaVehicleSummary,
    );
  }).pipe(
    Effect.annotateLogs({ connectionId }),
    Effect.annotateSpans({ "tesla.connection_id": connectionId }),
    Effect.withSpan("tesla.vehicles.list"),
  );

export const getTeslaVehicleStatus = (connectionId: string, vin: string) =>
  Effect.gen(function* () {
    const body = yield* requestFleetApi(
      connectionId,
      `/api/1/vehicles/${encodeURIComponent(vin)}/vehicle_data`,
      "vehicle_data.get",
    );
    const parsed = yield* decodeResponse(
      vehicleDataResponseSchema,
      body,
      "vehicle_data.get",
    );
    const observedAt = yield* Effect.sync(() => new Date().toISOString()).pipe(
      Effect.withSpan("tesla.vehicle_status.timestamp"),
    );
    const vehicle = parsed.response;
    if (vehicle.vin !== vin) {
      return yield* Effect.fail(
        new TeslaResponseDecodeError({
          operation: "vehicle_data.get",
          message: "Tesla returned a different vehicle.",
        }),
      );
    }
    return {
      vin: vehicle.vin,
      displayName: vehicleDisplayName(vehicle.display_name, vehicle.vin),
      state: normalizeVehicleState(vehicle.state),
      batteryLevel: vehicle.charge_state?.battery_level ?? null,
      estimatedRangeKm:
        vehicle.charge_state?.battery_range === undefined
          ? null
          : Math.round(vehicle.charge_state.battery_range * 1.60934),
      chargingState: normalizeChargingState(
        vehicle.charge_state?.charging_state,
      ),
      chargeLimitPercent: vehicle.charge_state?.charge_limit_soc ?? null,
      locked: vehicle.vehicle_state?.locked ?? null,
      cabinTempC: vehicle.climate_state?.inside_temp ?? null,
      climateOn: vehicle.climate_state?.is_climate_on ?? null,
      sentryMode: vehicle.vehicle_state?.sentry_mode ?? null,
      observedAt,
    } satisfies TeslaVehicleStatus;
  }).pipe(
    Effect.annotateLogs({ connectionId }),
    Effect.annotateSpans({ "tesla.connection_id": connectionId }),
    Effect.withSpan("tesla.vehicle_status.get"),
  );

const requestFleetApi = (
  connectionId: string,
  path: string,
  operation: string,
) =>
  Effect.gen(function* () {
    const config = yield* AppConfigService;
    const connection = yield* readTeslaConnection(connectionId);
    const isAllowed = yield* isWithinRateLimits(
      vehicleRequestLimits(connection.userId),
    ).pipe(asPersistenceError("rate_limit.count"));
    if (!isAllowed) {
      return yield* Effect.fail(
        new VehicleRateLimitError({ message: "Too many vehicle requests." }),
      );
    }
    const { accessToken } = yield* getTeslaAccessToken(connection);
    const url = new URL(path, ensureTrailingSlash(config.teslaFleetApiBaseUrl));
    const response = yield* fetchTesla(
      url,
      { headers: { authorization: `Bearer ${accessToken}` } },
      operation,
    );
    if (!response.ok) {
      yield* Effect.logWarning("tesla.fleet_api.rejected").pipe(
        Effect.annotateLogs({ operation, status: response.status }),
      );
      return yield* Effect.fail(
        new TeslaHttpError({ operation, status: response.status }),
      );
    }
    return yield* readJsonResponse(response, operation);
  }).pipe(
    Effect.annotateLogs({ connectionId, operation }),
    Effect.annotateSpans({
      "tesla.connection_id": connectionId,
      "tesla.operation": operation,
    }),
    Effect.withSpan("tesla.fleet_api.request"),
  );

const readTeslaConnection = (connectionId: string) =>
  Effect.gen(function* () {
    const connection = yield* getTeslaConnection(connectionId).pipe(
      asPersistenceError("tesla_connection.get"),
    );
    if (!connection) {
      return yield* Effect.fail(
        new TeslaConnectionNotFoundError({
          connectionId,
          message: "The Tesla connection was not found.",
        }),
      );
    }
    return connection;
  });

/**
 * Returns the Tesla access token of a connection that may ask for climate
 * changes. It lasts longer than the approval and the send together.
 */
export const getTeslaCommandToken = (connectionId: string) =>
  Effect.gen(function* () {
    const connection = yield* readTeslaConnection(connectionId);
    const token = yield* getTeslaAccessToken(connection, commandTokenSeconds);
    // Tesla can reduce the permissions when it renews a token.
    if (!hasScope(token.scopes, teslaCommandScope)) {
      return yield* Effect.fail(
        new TeslaCommandScopeError({
          message: "Tesla did not grant vehicle commands.",
        }),
      );
    }
    return token;
  }).pipe(Effect.withSpan("tesla.command_token.get"));

/**
 * Returns a usable Tesla access token. One caller at a time refreshes an
 * expired token, and the others wait for its result.
 */
const getTeslaAccessToken = (initial: TeslaConnection, minSecondsLeft = 60) =>
  Effect.gen(function* () {
    let connection = initial;
    const deadline = Date.now() + refreshWaitMs;
    for (;;) {
      const nowEpoch = yield* currentEpochSeconds;
      if (connection.expiresAtEpoch > nowEpoch + minSecondsLeft) {
        return {
          accessToken: yield* decryptToken(
            "tesla-access-token",
            connection,
            connection.accessTokenEncrypted,
          ),
          expiresAtEpoch: connection.expiresAtEpoch,
          scopes: connection.scopes,
        };
      }
      if (Date.now() >= deadline) {
        return yield* Effect.fail(
          new TeslaRequestError({
            operation: "oauth.refresh_token",
            message: "Another request is still refreshing the Tesla token.",
          }),
        );
      }
      const leaseId = randomUUID();
      const isClaimed = yield* claimTeslaRefresh(
        connection.id,
        connection.tokenVersion,
        leaseId,
      ).pipe(asPersistenceError("tesla_connection.claim_refresh"));
      if (isClaimed) {
        return yield* refreshTeslaAccessToken(connection, leaseId);
      }
      yield* Effect.sleep("250 millis");
      connection = yield* readTeslaConnection(connection.id);
    }
  }).pipe(
    Effect.annotateSpans({ "tesla.connection_id": initial.id }),
    Effect.withSpan("tesla.access_token.get"),
  );

const refreshTeslaAccessToken = (
  connection: TeslaConnection,
  leaseId: string,
) =>
  Effect.gen(function* () {
    const config = yield* AppConfigService;
    yield* Effect.logInfo("tesla.token.refresh_started").pipe(
      Effect.annotateLogs({
        connectionId: connection.id,
        tokenVersion: connection.tokenVersion,
      }),
    );
    const refreshToken = yield* decryptToken(
      "tesla-refresh-token",
      connection,
      connection.refreshTokenEncrypted,
    );
    const nowEpoch = yield* currentEpochSeconds;
    const refreshed = yield* requestTeslaToken(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: config.teslaClientId,
        refresh_token: refreshToken,
      }),
      "refresh_token",
    );
    const scopes = refreshed.scope ?? connection.scopes;
    const updated = yield* updateTeslaConnectionTokens(
      connection.id,
      connection.tokenVersion,
      leaseId,
      yield* encryptToken(
        "tesla-access-token",
        connection,
        refreshed.access_token,
      ),
      yield* encryptToken(
        "tesla-refresh-token",
        connection,
        refreshed.refresh_token,
      ),
      scopes,
      nowEpoch + refreshed.expires_in,
    ).pipe(asPersistenceError("tesla_connection.rotate_tokens"));
    if (!updated) {
      // The connection ended, or the lease ran out, while Tesla answered.
      return yield* Effect.fail(
        new TeslaPersistenceError({
          operation: "tesla_connection.rotate_tokens",
          message: "The Tesla connection changed during the token refresh.",
        }),
      );
    }
    yield* Effect.logInfo("tesla.token.refresh_completed").pipe(
      Effect.annotateLogs({ connectionId: connection.id }),
    );
    return {
      accessToken: refreshed.access_token,
      expiresAtEpoch: nowEpoch + refreshed.expires_in,
      scopes,
    };
  }).pipe(
    Effect.tapCause(() =>
      Effect.ignore(releaseTeslaRefresh(connection.id, leaseId)),
    ),
    Effect.withSpan("tesla.access_token.refresh"),
  );

const requestTeslaToken = (body: URLSearchParams, grantType: string) =>
  Effect.gen(function* () {
    const config = yield* AppConfigService;
    const response = yield* fetchTesla(
      config.teslaTokenEndpoint,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      },
      `oauth.${grantType}`,
    );
    const responseBody = yield* readJsonResponse(
      response,
      `oauth.${grantType}`,
    );
    if (!response.ok) {
      return yield* Effect.fail(
        new TeslaHttpError({
          operation: `oauth.${grantType}`,
          status: response.status,
        }),
      );
    }
    return yield* decodeResponse(
      teslaTokenResponseSchema,
      responseBody,
      `oauth.${grantType}`,
    );
  }).pipe(
    Effect.annotateLogs({ grantType }),
    Effect.annotateSpans({ "tesla.oauth.grant_type": grantType }),
    Effect.withSpan("tesla.oauth.token_request"),
  );

const fetchTesla = (url: string | URL, init: RequestInit, operation: string) =>
  Effect.tryPromise({
    try: () =>
      fetch(url, {
        ...init,
        signal: AbortSignal.timeout(teslaRequestTimeoutMs),
      }),
    catch: (cause) =>
      new TeslaRequestError({ operation, message: causeMessage(cause) }),
  }).pipe(
    Effect.annotateLogs({ operation }),
    Effect.annotateSpans({ "tesla.operation": operation }),
    Effect.withSpan("tesla.http.fetch"),
  );

const readJsonResponse = (response: Response, operation: string) =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) =>
        new TeslaRequestError({ operation, message: causeMessage(cause) }),
    });
    return yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: (cause) =>
        new TeslaResponseDecodeError({
          operation,
          message: causeMessage(cause),
        }),
    });
  }).pipe(
    Effect.annotateSpans({ "http.response.status_code": response.status }),
    Effect.withSpan("tesla.http.decode_json"),
  );

const decodeResponse = <A>(
  schema: z.ZodType<A>,
  value: unknown,
  operation: string,
) => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return Effect.fail(
      new TeslaResponseDecodeError({
        operation,
        message: parsed.error.issues.map((issue) => issue.message).join("; "),
      }),
    );
  }
  return Effect.succeed(parsed.data);
};

type TeslaTokenPurpose = Extract<KeyPurpose, `tesla-${string}-token`>;

// A Tesla token opens only for its own field, connection and member.
const encryptToken = (
  purpose: TeslaTokenPurpose,
  owner: Pick<TeslaConnection, "id" | "userId">,
  value: string,
) =>
  Effect.gen(function* () {
    const { keys } = yield* AppConfigService;
    return yield* Effect.try({
      try: () => keys.seal(purpose, [owner.id, owner.userId], value),
      catch: (cause) =>
        new TeslaTokenCryptoError({
          operation: `${purpose}.encrypt`,
          message: causeMessage(cause),
        }),
    });
  }).pipe(Effect.withSpan("tesla.token.encrypt"));

const decryptToken = (
  purpose: TeslaTokenPurpose,
  owner: Pick<TeslaConnection, "id" | "userId">,
  value: string,
) =>
  Effect.gen(function* () {
    const { keys } = yield* AppConfigService;
    return yield* Effect.try({
      try: () => keys.open(purpose, [owner.id, owner.userId], value),
      catch: (cause) =>
        new TeslaTokenCryptoError({
          operation: `${purpose}.decrypt`,
          message: causeMessage(cause),
        }),
    });
  }).pipe(Effect.withSpan("tesla.token.decrypt"));

const asPersistenceError = (operation: string) =>
  Effect.mapError(
    (cause: unknown) =>
      new TeslaPersistenceError({ operation, message: causeMessage(cause) }),
  );

const makeConnectionId = Effect.try({
  try: () => randomUUID(),
  catch: (cause) =>
    new TeslaTokenCryptoError({
      operation: "connection_id.generate",
      message: causeMessage(cause),
    }),
}).pipe(Effect.withSpan("tesla.connection_id.generate"));

const currentEpochSeconds = Effect.sync(() =>
  Math.floor(Date.now() / 1_000),
).pipe(Effect.withSpan("tesla.clock.epoch_seconds"));

function causeMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}
