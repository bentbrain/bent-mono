import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";
import { z } from "zod";

import { decodeRequired } from "./decode";
import { inTransaction } from "./transaction";

interface RateLimit {
  bucket: string;
  maxRequests: number;
  windowSeconds: number;
}

const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;

/** Vehicle requests, per member and for everyone together. */
export const vehicleRequestLimits = (userId: string): RateLimit[] => [
  ...windows(`vehicle/user/${userId}`, [
    [30, minute],
    [500, day],
  ]),
  ...windows("vehicle/all", [
    [120, minute],
    [2_000, day],
  ]),
];

/** Calls to the climate tools, per member and for everyone together. */
export const climateRequestLimits = (userId: string): RateLimit[] => [
  ...windows(`climate/user/${userId}`, [
    [30, minute],
    [500, day],
  ]),
  ...windows("climate/all", [
    [120, minute],
    [2_000, day],
  ]),
];

/** Client registrations, per network address and for everyone together. */
export const registrationLimits = (addressFingerprint: string): RateLimit[] => [
  ...windows(`registration/address/${addressFingerprint}`, [[10, hour]]),
  ...windows("registration/all", [
    [60, hour],
    [200, day],
  ]),
];

function windows(name: string, limits: [number, number][]): RateLimit[] {
  return limits.map(([maxRequests, windowSeconds]) => ({
    bucket: `${name}/${windowSeconds}`,
    maxRequests,
    windowSeconds,
  }));
}

const countRowSchema = z.object({ request_count: z.coerce.number().int() });

/**
 * Counts one request against each limit and returns whether all of them allow
 * it. A request that one limit refuses does not use up the limits after it.
 */
export const isWithinRateLimits = (limits: readonly RateLimit[]) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    for (const { bucket, maxRequests, windowSeconds } of limits) {
      const rows = yield* sql<Record<string, unknown>>`
        INSERT INTO rate_limits (bucket, window_start, request_count)
        VALUES (
          ${bucket},
          TO_TIMESTAMP(FLOOR(EXTRACT(EPOCH FROM NOW()) / ${windowSeconds}::int) * ${windowSeconds}::int),
          1
        )
        ON CONFLICT (bucket, window_start) DO UPDATE
        SET request_count = rate_limits.request_count + 1
        RETURNING request_count
      `;
      const row = yield* decodeRequired(countRowSchema, rows[0], "rate_limit");
      if (row.request_count > maxRequests) {
        return false;
      }
    }
    return true;
  }).pipe(inTransaction, Effect.withSpan("db.rate_limit.count"));
