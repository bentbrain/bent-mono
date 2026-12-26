import { randomUUID } from "node:crypto";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";

interface AuditEvent {
  type:
    | "climate.requested"
    | "connection.disconnected"
    | "connection.replaced"
    | "invite.created"
    | "invite.revoked"
    | "member.revoked"
    | "session.replay_detected"
    | "tesla.oauth.connected";
  userId?: string | null;
  clientId?: string | null;
  connectionId?: string | null;
  details?: Record<string, string | null>;
}

/** Adds an audit event. The database refuses to change or remove one. */
export const recordAuditEvent = ({
  type,
  userId = null,
  clientId = null,
  connectionId = null,
  details = {},
}: AuditEvent) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      INSERT INTO audit_events (
        id, event_type, user_id, client_id, connection_id, details
      )
      VALUES (
        ${randomUUID()}, ${type}, ${userId}, ${clientId}, ${connectionId},
        ${JSON.stringify(details)}::jsonb
      )
    `;
  });
