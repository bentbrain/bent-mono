import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";

import { requireCurrentSchema } from "./schema-version";

/**
 * Runs database work in a transaction with server-side time limits, so a slow
 * query, a held lock or a stalled caller releases its connection. The limits
 * apply per transaction because connection poolers do not accept them as
 * connection settings.
 */
export const withTimeLimits = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          SELECT
            set_config('statement_timeout', '10s', true),
            set_config('lock_timeout', '10s', true),
            set_config('idle_in_transaction_session_timeout', '15s', true)
        `;
        return yield* work;
      }),
    );
  });

/** Runs a time-limited transaction against a database with a current schema. */
export const inTransaction = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  withTimeLimits(requireCurrentSchema.pipe(Effect.andThen(work)));

/**
 * A transaction that decides or changes who has access. These run one at a
 * time, so each one sees the finished result of the one before it. The lock
 * comes before every row lock and ends with the transaction. NOW() is when the
 * transaction started, possibly before the lock, so times that order access
 * changes use CLOCK_TIMESTAMP().
 */
export const inMembershipTransaction = <A, E, R>(
  work: Effect.Effect<A, E, R>,
) =>
  inTransaction(
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      yield* sql`SELECT pg_advisory_xact_lock(7264108339125)`;
      return yield* work;
    }),
  );
