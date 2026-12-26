import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";
import { z } from "zod";

import { AppConfigService } from "../config";
import { climateScope, teslaCommandScope } from "../scopes";

import { recordAuditEvent } from "./audit";
import { decodeOptional, decodeRequired } from "./decode";
import { signSessionRecord } from "./session-record";
import { inTransaction } from "./transaction";

const epochSchema = z.coerce.number().finite();

const teslaConnectionRowSchema = z.object({
  id: z.string().min(1),
  user_id: z.string().min(1),
  access_token_encrypted: z.string().min(1),
  refresh_token_encrypted: z.string().min(1),
  token_version: z.coerce.number().int().positive(),
  scopes: z.string().min(1),
  expires_at_epoch: epochSchema,
});

const generationRowSchema = z.object({
  authorization_generation: z.coerce.number().int().positive(),
});

const connectionSummaryRowSchema = z.object({
  id: z.string().min(1),
  client_name: z.string().nullable(),
  created_at: z.coerce.date(),
  session_expires_at: z.coerce.date(),
  can_request_climate: z.boolean(),
});

const endedConnectionRowSchema = z.object({
  id: z.string().min(1),
  client_id: z.string().min(1).nullable(),
  user_id: z.string().min(1).nullable(),
});

/** The member behind a pending connection, at one authorization generation. */
export interface MemberGrant {
  userId: string;
  clerkUserId: string;
  userGeneration: number;
}

export interface TeslaConnection {
  id: string;
  userId: string;
  accessTokenEncrypted: string;
  refreshTokenEncrypted: string;
  tokenVersion: number;
  scopes: string;
  expiresAtEpoch: number;
}

export interface AuthorizationCodeRecord {
  clientId: string;
  redirectUri: string;
  resource: string;
  scopes: string;
  codeChallenge: string;
  familyId: string;
  expiresAtEpoch: number;
  /** When the whole connection ends, however often its tokens are renewed. */
  sessionExpiresAtEpoch: number;
}

const refreshLeaseSeconds = 20;

const isGrantCurrent = (member: MemberGrant) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT id
      FROM app_users
      WHERE id = ${member.userId}
        AND clerk_user_id = ${member.clerkUserId}
        AND authorization_generation = ${member.userGeneration}
        AND status = 'active'
      FOR SHARE
    `;
    return rows.length === 1;
  });

/** Records an approved consent, so that its Tesla callback works once. */
export const startTeslaSignIn = (
  signInId: string,
  userId: string,
  clientId: string,
  expiresAtEpoch: number,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      INSERT INTO tesla_sign_ins (id, user_id, client_id, expires_at)
      VALUES (${signInId}, ${userId}, ${clientId}, TO_TIMESTAMP(${expiresAtEpoch}))
    `;
  }).pipe(inTransaction, Effect.withSpan("db.tesla_sign_in.start"));

/**
 * Uses up a Tesla sign-in. `used` also covers one that never existed or has
 * expired. `inactive` means the member lost access since the consent page.
 */
export const redeemTeslaSignIn = (signInId: string, member: MemberGrant) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const isCurrent = yield* isGrantCurrent(member);
    const rows = yield* sql<Record<string, unknown>>`
      UPDATE tesla_sign_ins
      SET used_at = NOW()
      WHERE id = ${signInId}
        AND user_id = ${member.userId}
        AND used_at IS NULL
        AND expires_at > NOW()
      RETURNING id
    `;
    if (rows.length === 0) {
      return "used" as const;
    }
    return isCurrent ? ("ready" as const) : ("inactive" as const);
  }).pipe(inTransaction, Effect.withSpan("db.tesla_sign_in.redeem"));

/**
 * Stores a Tesla connection and its authorization code. Returns false without
 * storing anything when the member lost access in the meantime.
 */
export const completeTeslaAuthorization = (
  connection: TeslaConnection,
  member: MemberGrant,
  codeHash: string,
  code: AuthorizationCodeRecord,
) =>
  Effect.gen(function* () {
    const { keys } = yield* AppConfigService;
    const sql = yield* PgClient.PgClient;
    if (!(yield* isGrantCurrent(member))) {
      return false;
    }
    const connectionRows = yield* sql<Record<string, unknown>>`
      INSERT INTO tesla_connections (
        id, user_id, client_id, redirect_uri, access_token_encrypted,
        refresh_token_encrypted, token_version, scopes, expires_at
      ) VALUES (
        ${connection.id}, ${member.userId}, ${code.clientId}, ${code.redirectUri},
        ${connection.accessTokenEncrypted}, ${connection.refreshTokenEncrypted},
        ${connection.tokenVersion}, ${connection.scopes},
        TO_TIMESTAMP(${connection.expiresAtEpoch})
      )
      RETURNING authorization_generation
    `;
    const { authorization_generation: connectionGeneration } =
      yield* decodeRequired(
        generationRowSchema,
        connectionRows[0],
        "tesla_connection",
      );
    const signature = signSessionRecord(
      keys,
      "session-authorization-code",
      codeHash,
      {
        clientId: code.clientId,
        userId: member.userId,
        userGeneration: member.userGeneration,
        connectionId: connection.id,
        connectionGeneration,
        resource: code.resource,
        scopes: code.scopes,
        familyId: code.familyId,
        expiresAtEpoch: code.expiresAtEpoch,
        sessionExpiresAtEpoch: code.sessionExpiresAtEpoch,
      },
      [code.redirectUri, code.codeChallenge],
    );
    yield* sql`
      INSERT INTO oauth_authorization_codes (
        code_hash, client_id, connection_id, redirect_uri, resource, scopes,
        code_challenge, family_id, expires_at, session_expires_at, signature
      ) VALUES (
        ${codeHash}, ${code.clientId}, ${connection.id}, ${code.redirectUri},
        ${code.resource}, ${code.scopes}, ${code.codeChallenge}, ${code.familyId},
        TO_TIMESTAMP(${code.expiresAtEpoch}),
        TO_TIMESTAMP(${code.sessionExpiresAtEpoch}), ${signature}
      )
    `;
    yield* recordAuditEvent({
      type: "tesla.oauth.connected",
      userId: member.userId,
      clientId: code.clientId,
      connectionId: connection.id,
      details: { scopes: code.scopes },
    });
    return true;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.tesla_authorization.complete", {
      attributes: {
        "oauth.client_id": code.clientId,
        "tesla.connection_id": connection.id,
      },
    }),
  );

/** Reads a connection that is still in use by an active member. */
export const getTeslaConnection = (connectionId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT
        tc.id,
        tc.user_id,
        tc.access_token_encrypted,
        tc.refresh_token_encrypted,
        tc.token_version,
        tc.scopes,
        EXTRACT(EPOCH FROM tc.expires_at) AS expires_at_epoch
      FROM tesla_connections tc
      INNER JOIN app_users au ON au.id = tc.user_id AND au.status = 'active'
      WHERE tc.id = ${connectionId} AND tc.disconnected_at IS NULL
    `;
    const row = yield* decodeOptional(
      teslaConnectionRowSchema,
      rows[0],
      "tesla_connection",
    );
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      userId: row.user_id,
      accessTokenEncrypted: row.access_token_encrypted,
      refreshTokenEncrypted: row.refresh_token_encrypted,
      tokenVersion: row.token_version,
      scopes: row.scopes,
      expiresAtEpoch: row.expires_at_epoch,
    } satisfies TeslaConnection;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.tesla_connection.get", {
      attributes: { "tesla.connection_id": connectionId },
    }),
  );

/**
 * Reserves the token refresh of one connection for a short time. The caller
 * talks to Tesla without holding a database connection or lock. The lease ends
 * on its own when the caller stops.
 */
export const claimTeslaRefresh = (
  connectionId: string,
  expectedVersion: number,
  leaseId: string,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      UPDATE tesla_connections
      SET
        refresh_lease_id = ${leaseId},
        refresh_lease_expires_at = NOW() + MAKE_INTERVAL(secs => ${refreshLeaseSeconds})
      WHERE id = ${connectionId}
        AND token_version = ${expectedVersion}
        AND disconnected_at IS NULL
        AND (refresh_lease_id IS NULL OR refresh_lease_expires_at <= NOW())
      RETURNING id
    `;
    return rows.length === 1;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.tesla_connection.claim_refresh", {
      attributes: { "tesla.connection_id": connectionId },
    }),
  );

export const releaseTeslaRefresh = (connectionId: string, leaseId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      UPDATE tesla_connections
      SET refresh_lease_id = NULL, refresh_lease_expires_at = NULL
      WHERE id = ${connectionId} AND refresh_lease_id = ${leaseId}
    `;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.tesla_connection.release_refresh"),
  );

/** Saves refreshed tokens and ends the lease that allowed the refresh. */
export const updateTeslaConnectionTokens = (
  connectionId: string,
  expectedVersion: number,
  leaseId: string,
  accessTokenEncrypted: string,
  refreshTokenEncrypted: string,
  scopes: string,
  expiresAtEpoch: number,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      UPDATE tesla_connections
      SET
        access_token_encrypted = ${accessTokenEncrypted},
        refresh_token_encrypted = ${refreshTokenEncrypted},
        token_version = token_version + 1,
        scopes = ${scopes},
        expires_at = TO_TIMESTAMP(${expiresAtEpoch}),
        refresh_lease_id = NULL,
        refresh_lease_expires_at = NULL,
        updated_at = NOW()
      WHERE id = ${connectionId}
        AND token_version = ${expectedVersion}
        AND refresh_lease_id = ${leaseId}
        AND disconnected_at IS NULL
      RETURNING id
    `;
    return rows.length === 1;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.tesla_connection.rotate_tokens", {
      attributes: {
        "tesla.connection_id": connectionId,
        "tesla.token_version": expectedVersion,
      },
    }),
  );

/** A person's own connections that can still read their vehicles. */
export const listConnections = (clerkUserId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT
        tc.id,
        oc.client_name,
        tc.created_at,
        MAX(rt.session_expires_at) AS session_expires_at,
        BOOL_OR(
          ${climateScope} = ANY(STRING_TO_ARRAY(rt.scopes, ' '))
          AND ${teslaCommandScope} = ANY(STRING_TO_ARRAY(tc.scopes, ' '))
        ) AS can_request_climate
      FROM tesla_connections tc
      INNER JOIN app_users au ON au.id = tc.user_id AND au.status = 'active'
      INNER JOIN oauth_clients oc ON oc.client_id = tc.client_id
      INNER JOIN oauth_refresh_tokens rt
        ON rt.connection_id = tc.id
        AND rt.used_at IS NULL
        AND rt.revoked_at IS NULL
        AND rt.expires_at > NOW()
      WHERE au.clerk_user_id = ${clerkUserId} AND tc.disconnected_at IS NULL
      GROUP BY tc.id, oc.client_name
      ORDER BY tc.created_at DESC
    `;
    const connections = yield* Effect.forEach(rows, (row) =>
      decodeRequired(connectionSummaryRowSchema, row, "connection"),
    );
    return connections.map((row) => ({
      id: row.id,
      clientName: row.client_name,
      connectedAt: row.created_at,
      expiresAt: row.session_expires_at,
      canRequestClimate: row.can_request_climate,
    }));
  }).pipe(inTransaction, Effect.withSpan("db.connection.list"));

/** Ends one of a person's own connections. */
export const disconnect = (connectionId: string, clerkUserId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      SELECT id FROM app_users WHERE clerk_user_id = ${clerkUserId} FOR UPDATE
    `;
    const ended = yield* endConnections(sql`
      id = ${connectionId}
      AND user_id = (SELECT id FROM app_users WHERE clerk_user_id = ${clerkUserId})
    `);
    for (const connection of ended) {
      yield* recordAuditEvent({
        type: "connection.disconnected",
        userId: connection.userId,
        clientId: connection.clientId,
        connectionId: connection.id,
      });
    }
    return ended.length > 0;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.connection.disconnect", {
      attributes: { "tesla.connection_id": connectionId },
    }),
  );

/**
 * Ends the matching connections: deletes their Tesla credentials, spends their
 * codes, revokes their sessions and moves them to a new generation. The new
 * token version stops a refresh that is still running from saving its tokens.
 * Lock the member first.
 */
export const endConnections = (
  condition: ReturnType<PgClient.PgClient["literal"]>,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      UPDATE tesla_connections
      SET
        access_token_encrypted = NULL,
        refresh_token_encrypted = NULL,
        token_version = token_version + 1,
        authorization_generation = authorization_generation + 1,
        refresh_lease_id = NULL,
        refresh_lease_expires_at = NULL,
        disconnected_at = NOW(),
        updated_at = NOW()
      WHERE disconnected_at IS NULL AND (${condition})
      RETURNING id, client_id, user_id
    `;
    const ended = yield* Effect.forEach(rows, (row) =>
      decodeRequired(endedConnectionRowSchema, row, "tesla_connection"),
    );
    if (ended.length > 0) {
      const connections = sql.in(
        "connection_id",
        ended.map(({ id }) => id),
      );
      yield* sql`
        UPDATE oauth_authorization_codes SET used_at = NOW()
        WHERE used_at IS NULL AND ${connections}
      `;
      yield* sql`
        UPDATE oauth_refresh_tokens SET revoked_at = NOW()
        WHERE revoked_at IS NULL AND ${connections}
      `;
      yield* sql`
        UPDATE oauth_access_tokens SET revoked_at = NOW()
        WHERE revoked_at IS NULL AND ${connections}
      `;
    }
    return ended.map((row) => ({
      id: row.id,
      clientId: row.client_id,
      userId: row.user_id,
    }));
  });
