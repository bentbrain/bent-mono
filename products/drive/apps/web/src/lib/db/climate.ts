import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";
import { z } from "zod";

import { hasScope, teslaCommandScope } from "../scopes";

import { recordAuditEvent } from "./audit";
import { decodeOptional } from "./decode";
import { inTransaction } from "./transaction";

import type { CommandGrant } from "../climate/grant";

const connectionRowSchema = z.object({ scopes: z.string() });

// Locks the member and then the connection before reading them. A revocation, a
// disconnect or a loss of Tesla's permission that has started therefore
// finishes first and is seen here.
const isActive = (grant: CommandGrant) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const members = yield* sql<Record<string, unknown>>`
      SELECT id
      FROM app_users
      WHERE id = ${grant.userId}
        AND authorization_generation = ${grant.userGeneration}
        AND status = 'active'
      FOR UPDATE
    `;
    if (members.length === 0) {
      return false;
    }
    const connections = yield* sql<Record<string, unknown>>`
      SELECT tc.scopes
      FROM tesla_connections tc
      WHERE tc.id = ${grant.connectionId}
        AND tc.user_id = ${grant.userId}
        AND tc.client_id = ${grant.clientId}
        AND tc.authorization_generation = ${grant.connectionGeneration}
        AND tc.disconnected_at IS NULL
        AND EXISTS (
          SELECT 1 FROM oauth_refresh_tokens rt
          WHERE rt.connection_id = tc.id
            AND rt.family_id = ${grant.familyId}
            AND rt.used_at IS NULL
            AND rt.revoked_at IS NULL
            AND rt.expires_at > NOW()
        )
      FOR UPDATE OF tc
    `;
    const connection = yield* decodeOptional(
      connectionRowSchema,
      connections[0],
      "tesla_connection",
    );
    return (
      connection !== null && hasScope(connection.scopes, teslaCommandScope)
    );
  });

/** Whether the session behind a climate request still has access. */
export const isCommandGrantActive = (grant: CommandGrant) =>
  isActive(grant).pipe(
    inTransaction,
    Effect.withSpan("db.command_grant.check"),
  );

/**
 * Records that an app is about to ask for a climate change. Returns false
 * without recording anything when its access has ended.
 */
export const recordClimateRequest = (
  grant: CommandGrant,
  details: Record<string, string | null>,
) =>
  Effect.gen(function* () {
    if (!(yield* isActive(grant))) {
      return false;
    }
    yield* recordAuditEvent({
      type: "climate.requested",
      userId: grant.userId,
      clientId: grant.clientId,
      connectionId: grant.connectionId,
      details,
    });
    return true;
  }).pipe(inTransaction, Effect.withSpan("db.climate_request.record"));

const memberRowSchema = z.object({ id: z.string().min(1) });

/** The Drive member ID of a signed-in person, or null without access. */
export const findActiveMemberId = (clerkUserId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT id FROM app_users
      WHERE clerk_user_id = ${clerkUserId} AND status = 'active'
    `;
    const row = yield* decodeOptional(memberRowSchema, rows[0], "app_user");
    return row?.id ?? null;
  }).pipe(inTransaction, Effect.withSpan("db.member.find"));
