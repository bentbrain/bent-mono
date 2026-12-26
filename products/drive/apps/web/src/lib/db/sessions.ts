import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";
import { z } from "zod";

import { AppConfigService } from "../config";
import { identifiesOneConnector } from "../oauth";
import { climateAccessTtlSeconds, climateScope, hasScope } from "../scopes";

import { recordAuditEvent } from "./audit";
import { endConnections } from "./connections";
import { decodeOptional } from "./decode";
import { isSessionRecordValid, signSessionRecord } from "./session-record";
import { inTransaction } from "./transaction";

import type { SessionGrant } from "./session-record";

// Rows written before sessions were signed have no signature, family or
// session end. They never pass verification.
const grantRowSchema = z.object({
  client_id: z.string().min(1),
  user_id: z.string().min(1),
  user_generation: z.coerce.number().int().positive(),
  connection_id: z.string().min(1),
  connection_generation: z.coerce.number().int().positive(),
  resource: z.string().min(1),
  scopes: z.string().min(1),
  family_id: z.string().nullable(),
  expires_at_epoch: z.coerce.number(),
  session_expires_at_epoch: z.coerce.number().nullable(),
  signature: z.string().nullable(),
});

const authorizationCodeRowSchema = grantRowSchema.extend({
  redirect_uri: z.string().min(1),
  code_challenge: z.string().min(1),
  is_used: z.boolean(),
  is_expired: z.boolean(),
});

const refreshTokenRowSchema = grantRowSchema.extend({
  is_used: z.boolean(),
  is_revoked: z.boolean(),
  is_expired: z.boolean(),
});

export interface OAuthTokenMaterial {
  accessTokenHash: string;
  refreshTokenHash: string;
  accessExpiresAtEpoch: number;
  refreshExpiresAtEpoch: number;
}

type TokenIssue =
  | { status: "issued"; grant: SessionGrant }
  | { status: "replayed" | "invalid" };

/**
 * Exchanges an authorization code once. Presenting a used code again ends the
 * sessions that came from it. A new connection from the same client replaces
 * the member's earlier one.
 */
export const exchangeAuthorizationCodeForTokens = (
  codeHash: string,
  clientId: string,
  redirectUri: string,
  resource: string,
  codeChallenge: string,
  tokens: OAuthTokenMaterial,
) =>
  Effect.gen(function* () {
    const { keys } = yield* AppConfigService;
    const sql = yield* PgClient.PgClient;
    // Every change to a member's sessions locks the member first, so an
    // exchange finishes entirely before or entirely after a revocation.
    yield* sql`
      SELECT au.id
      FROM oauth_authorization_codes oac
      INNER JOIN tesla_connections tc ON tc.id = oac.connection_id
      INNER JOIN app_users au ON au.id = tc.user_id
      WHERE oac.code_hash = ${codeHash}
      FOR UPDATE OF au
    `;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT
        ${grantColumns(sql)},
        t.redirect_uri,
        t.code_challenge,
        t.used_at IS NOT NULL AS is_used,
        t.expires_at <= NOW() AS is_expired
      FROM oauth_authorization_codes t
      ${activeConnection(sql)}
      WHERE t.code_hash = ${codeHash}
      FOR UPDATE OF t
    `;
    const row = yield* decodeOptional(
      authorizationCodeRowSchema,
      rows[0],
      "oauth_code",
    );
    const code = toGrant(row);
    if (
      !row ||
      !code ||
      !isSessionRecordValid(
        keys,
        "session-authorization-code",
        codeHash,
        code,
        row.signature,
        [row.redirect_uri, row.code_challenge],
      )
    ) {
      return { status: "invalid" } satisfies TokenIssue;
    }
    if (
      code.clientId !== clientId ||
      code.resource !== resource ||
      row.redirect_uri !== redirectUri ||
      row.code_challenge !== codeChallenge
    ) {
      return { status: "invalid" } satisfies TokenIssue;
    }
    if (row.is_used) {
      yield* revokeFamily(code);
      return { status: "replayed" } satisfies TokenIssue;
    }
    if (row.is_expired) {
      return { status: "invalid" } satisfies TokenIssue;
    }
    yield* sql`
      UPDATE oauth_authorization_codes
      SET used_at = NOW()
      WHERE code_hash = ${codeHash}
    `;
    const replaced = yield* endConnections(sql`
      user_id = ${code.userId}
      AND id <> ${code.connectionId}
      AND ${
        identifiesOneConnector(redirectUri)
          ? sql`(client_id = ${clientId} OR redirect_uri = ${redirectUri})`
          : sql`client_id = ${clientId}`
      }
    `);
    for (const connection of replaced) {
      yield* recordAuditEvent({
        type: "connection.replaced",
        userId: connection.userId,
        clientId: connection.clientId,
        connectionId: connection.id,
        details: { replacedBy: code.connectionId },
      });
    }
    return {
      status: "issued",
      grant: yield* issueTokens(code, tokens),
    } satisfies TokenIssue;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.oauth_code.exchange", {
      attributes: { "oauth.client_id": clientId },
    }),
  );

/** Replaces a refresh token. Presenting a used one ends its sessions. */
export const rotateRefreshToken = (
  refreshTokenHash: string,
  clientId: string,
  resource: string,
  tokens: OAuthTokenMaterial,
) =>
  Effect.gen(function* () {
    const { keys } = yield* AppConfigService;
    const sql = yield* PgClient.PgClient;
    // As in the exchange above, so that ending a session also covers a token
    // that another request is just issuing.
    yield* sql`
      SELECT au.id
      FROM oauth_refresh_tokens rt
      INNER JOIN tesla_connections tc ON tc.id = rt.connection_id
      INNER JOIN app_users au ON au.id = tc.user_id
      WHERE rt.token_hash = ${refreshTokenHash}
      FOR UPDATE OF au
    `;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT
        ${grantColumns(sql)},
        t.used_at IS NOT NULL AS is_used,
        t.revoked_at IS NOT NULL AS is_revoked,
        t.expires_at <= NOW() AS is_expired
      FROM oauth_refresh_tokens t
      ${activeConnection(sql)}
      WHERE t.token_hash = ${refreshTokenHash}
        AND t.client_id = ${clientId}
        AND t.resource = ${resource}
      FOR UPDATE OF t
    `;
    const row = yield* decodeOptional(
      refreshTokenRowSchema,
      rows[0],
      "oauth_refresh_token",
    );
    const current = toGrant(row);
    if (
      !row ||
      !current ||
      !isSessionRecordValid(
        keys,
        "session-refresh-token",
        refreshTokenHash,
        current,
        row.signature,
      )
    ) {
      return { status: "invalid" } satisfies TokenIssue;
    }
    if (row.is_used) {
      yield* revokeFamily(current);
      return { status: "replayed" } satisfies TokenIssue;
    }
    if (row.is_revoked || row.is_expired) {
      return { status: "invalid" } satisfies TokenIssue;
    }
    yield* sql`
      UPDATE oauth_refresh_tokens
      SET used_at = NOW(), successor_token_hash = ${tokens.refreshTokenHash}
      WHERE token_hash = ${refreshTokenHash}
    `;
    return {
      status: "issued",
      grant: yield* issueTokens(current, tokens),
    } satisfies TokenIssue;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.oauth_refresh_token.rotate", {
      attributes: { "oauth.client_id": clientId },
    }),
  );

export const getAccessSession = (accessTokenHash: string) =>
  Effect.gen(function* () {
    const { keys } = yield* AppConfigService;
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT ${grantColumns(sql)}
      FROM oauth_access_tokens t
      ${activeConnection(sql)}
      WHERE t.token_hash = ${accessTokenHash}
        AND t.expires_at > NOW()
        AND t.revoked_at IS NULL
    `;
    const row = yield* decodeOptional(
      grantRowSchema,
      rows[0],
      "oauth_access_token",
    );
    const grant = toGrant(row);
    return row &&
      grant &&
      isSessionRecordValid(
        keys,
        "session-access-token",
        accessTokenHash,
        grant,
        row.signature,
      )
      ? grant
      : null;
  }).pipe(inTransaction, Effect.withSpan("db.oauth_access_token.get"));

// Both fragments expect the code or token table to be named `t`.
const grantColumns = (sql: PgClient.PgClient) => sql`
  t.client_id,
  t.connection_id,
  t.resource,
  t.scopes,
  t.family_id,
  t.signature,
  EXTRACT(EPOCH FROM t.expires_at) AS expires_at_epoch,
  EXTRACT(EPOCH FROM t.session_expires_at) AS session_expires_at_epoch,
  au.id AS user_id,
  au.authorization_generation AS user_generation,
  tc.authorization_generation AS connection_generation
`;

const activeConnection = (sql: PgClient.PgClient) => sql`
  INNER JOIN tesla_connections tc
    ON tc.id = t.connection_id AND tc.disconnected_at IS NULL
  INNER JOIN app_users au ON au.id = tc.user_id AND au.status = 'active'
`;

/** Issues one access and refresh token pair that ends with the session. */
const issueTokens = (previous: SessionGrant, tokens: OAuthTokenMaterial) =>
  Effect.gen(function* () {
    const { keys } = yield* AppConfigService;
    const sql = yield* PgClient.PgClient;
    const access: SessionGrant = {
      ...previous,
      expiresAtEpoch: Math.min(
        tokens.accessExpiresAtEpoch,
        previous.sessionExpiresAtEpoch,
        hasScope(previous.scopes, climateScope)
          ? Math.floor(Date.now() / 1_000) + climateAccessTtlSeconds
          : Infinity,
      ),
    };
    const refresh: SessionGrant = {
      ...previous,
      expiresAtEpoch: Math.min(
        tokens.refreshExpiresAtEpoch,
        previous.sessionExpiresAtEpoch,
      ),
    };
    yield* sql`
      INSERT INTO oauth_access_tokens ${sql.insert(
        tokenRow(
          tokens.accessTokenHash,
          access,
          signSessionRecord(
            keys,
            "session-access-token",
            tokens.accessTokenHash,
            access,
          ),
        ),
      )}
    `;
    yield* sql`
      INSERT INTO oauth_refresh_tokens ${sql.insert(
        tokenRow(
          tokens.refreshTokenHash,
          refresh,
          signSessionRecord(
            keys,
            "session-refresh-token",
            tokens.refreshTokenHash,
            refresh,
          ),
        ),
      )}
    `;
    return access;
  });

function tokenRow(tokenHash: string, grant: SessionGrant, signature: string) {
  return {
    token_hash: tokenHash,
    client_id: grant.clientId,
    connection_id: grant.connectionId,
    resource: grant.resource,
    scopes: grant.scopes,
    family_id: grant.familyId,
    expires_at: new Date(grant.expiresAtEpoch * 1_000),
    session_expires_at: new Date(grant.sessionExpiresAtEpoch * 1_000),
    signature,
  };
}

const revokeFamily = (grant: SessionGrant) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      UPDATE oauth_refresh_tokens SET revoked_at = NOW()
      WHERE family_id = ${grant.familyId} AND revoked_at IS NULL
    `;
    yield* sql`
      UPDATE oauth_access_tokens SET revoked_at = NOW()
      WHERE family_id = ${grant.familyId} AND revoked_at IS NULL
    `;
    yield* recordAuditEvent({
      type: "session.replay_detected",
      userId: grant.userId,
      clientId: grant.clientId,
      connectionId: grant.connectionId,
    });
  });

function toGrant(
  row: z.infer<typeof grantRowSchema> | null,
): SessionGrant | null {
  if (row?.family_id == null || row.session_expires_at_epoch === null) {
    return null;
  }
  return {
    clientId: row.client_id,
    userId: row.user_id,
    userGeneration: row.user_generation,
    connectionId: row.connection_id,
    connectionGeneration: row.connection_generation,
    resource: row.resource,
    scopes: row.scopes,
    familyId: row.family_id,
    expiresAtEpoch: row.expires_at_epoch,
    sessionExpiresAtEpoch: row.session_expires_at_epoch,
  };
}
