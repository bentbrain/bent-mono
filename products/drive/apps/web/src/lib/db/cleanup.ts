import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";

import { endConnections } from "./connections";
import { inTransaction } from "./transaction";

/**
 * Removes records that no longer matter, at most once an hour. Used codes and
 * refresh tokens stay until their whole session has ended, so presenting an
 * old one is still noticed. Audit events and connection rows stay.
 */
export const removeExpiredRecords = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const claimed = yield* sql<Record<string, unknown>>`
    INSERT INTO rate_limits (bucket, window_start, request_count)
    VALUES ('cleanup', DATE_TRUNC('hour', NOW()), 1)
    ON CONFLICT DO NOTHING
    RETURNING bucket
  `;
  if (claimed.length === 0) {
    return;
  }
  // Tesla credentials go as soon as nothing can use them. Those from before
  // version 2 stay until it has been in use for a week, because the previous
  // release needs them before the switch and after a rollback.
  yield* endConnections(sql`
    updated_at < NOW() - INTERVAL '1 hour'
    AND (
      client_id IS NOT NULL
      OR EXISTS (
        SELECT 1 FROM tesla_connections current
        WHERE current.client_id IS NOT NULL
          AND current.created_at < NOW() - INTERVAL '7 days'
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM oauth_refresh_tokens rt
      WHERE rt.connection_id = tesla_connections.id
        AND rt.signature IS NOT NULL
        AND rt.used_at IS NULL
        AND rt.revoked_at IS NULL
        AND rt.expires_at > NOW()
    )
  `);
  yield* sql`
    DELETE FROM oauth_access_tokens WHERE expires_at < NOW() - INTERVAL '1 day'
  `;
  yield* sql`
    DELETE FROM oauth_refresh_tokens
    WHERE COALESCE(session_expires_at, expires_at) < NOW() - INTERVAL '1 day'
  `;
  yield* sql`
    DELETE FROM oauth_authorization_codes
    WHERE COALESCE(session_expires_at, expires_at) < NOW() - INTERVAL '1 day'
  `;
  yield* sql`
    DELETE FROM tesla_sign_ins WHERE expires_at < NOW() - INTERVAL '1 day'
  `;
  yield* sql`
    DELETE FROM rate_limits WHERE window_start < NOW() - INTERVAL '2 days'
  `;
  // A client that never led to a connection.
  yield* sql`
    DELETE FROM oauth_clients oc
    WHERE oc.created_at < NOW() - INTERVAL '30 days'
      AND NOT EXISTS (SELECT 1 FROM tesla_sign_ins t WHERE t.client_id = oc.client_id)
      AND NOT EXISTS (SELECT 1 FROM tesla_connections t WHERE t.client_id = oc.client_id)
      AND NOT EXISTS (SELECT 1 FROM oauth_authorization_codes t WHERE t.client_id = oc.client_id)
      AND NOT EXISTS (SELECT 1 FROM oauth_access_tokens t WHERE t.client_id = oc.client_id)
      AND NOT EXISTS (SELECT 1 FROM oauth_refresh_tokens t WHERE t.client_id = oc.client_id)
      AND NOT EXISTS (SELECT 1 FROM audit_events t WHERE t.client_id = oc.client_id)
  `;
}).pipe(
  inTransaction,
  // The request that happens to run the cleanup does not depend on it.
  Effect.catchCause((cause) => Effect.logWarning("db.cleanup.failed", cause)),
  Effect.withSpan("db.cleanup"),
);
