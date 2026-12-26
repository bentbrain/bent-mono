import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";

/**
 * Runs database work in a transaction with server-side time limits, so a slow
 * query, a held lock or a stalled caller releases its connection. The limits
 * apply per transaction because connection poolers do not accept them as
 * connection settings. They leave room for one Tesla token request, which has
 * its own shorter limit.
 */
export const inTransaction = <A, E, R>(work: Effect.Effect<A, E, R>) =>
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
