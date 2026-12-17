import * as OtelTracer from "@effect/opentelemetry/OtelTracer";
import * as PgClient from "@effect/sql-pg/PgClient";
import { trace } from "@opentelemetry/api";
import { Cause, Effect, Layer, Logger, ManagedRuntime } from "effect";

import { AppConfigLive, AppConfigService } from "./config";

import type { SqlClient } from "effect/sql";

const DatabaseFromConfig = Layer.unwrap(
  AppConfigService.pipe(
    Effect.map((config) =>
      PgClient.layer({
        url: config.databaseUrl,
        maxConnections: 2,
        minConnections: 0,
        idleTimeout: "10 seconds",
        connectTimeout: "5 seconds",
        applicationName: "bent-drive-copilot",
        spanAttributes: {
          "db.system.name": "postgresql",
          "service.name": "bent-drive-copilot",
        },
      }),
    ),
  ),
);

const DatabaseLive = DatabaseFromConfig.pipe(Layer.provide(AppConfigLive));
const TelemetryLive = OtelTracer.layerWithoutOtelTracer.pipe(
  Layer.provide(
    Layer.sync(OtelTracer.OtelTracer, () =>
      trace.getTracer("bent-drive-copilot", "0.3.0"),
    ),
  ),
);

const AppLayer = Layer.mergeAll(
  AppConfigLive,
  DatabaseLive,
  TelemetryLive,
  Logger.layer([Logger.consoleJson]),
);

export type AppServices =
  AppConfigService | PgClient.PgClient | SqlClient.SqlClient;

export const AppRuntime = ManagedRuntime.make(AppLayer);

export function runAppResponse<E>(
  spanName: string,
  effect: Effect.Effect<Response, E, AppServices>,
  annotations: Record<string, string | number | boolean> = {},
): Promise<Response> {
  const observed = effect.pipe(
    Effect.annotateLogs(annotations),
    Effect.annotateSpans(annotations),
    Effect.tapCause((cause) =>
      Effect.logError("request.failed").pipe(
        Effect.annotateLogs({ spanName, cause: Cause.pretty(cause) }),
      ),
    ),
    Effect.catchCause(() =>
      Effect.succeed(
        Response.json(
          {
            error: "server_error",
            error_description:
              "Bent Drive Copilot could not complete the request.",
          },
          { status: 500, headers: { "cache-control": "no-store" } },
        ),
      ),
    ),
    Effect.withSpan(spanName, { attributes: annotations }),
  );
  return AppRuntime.runPromise(observed);
}

export function runApp<A, E>(
  effect: Effect.Effect<A, E, AppServices>,
): Promise<A> {
  return AppRuntime.runPromise(effect);
}
