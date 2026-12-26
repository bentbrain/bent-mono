import { randomUUID } from "node:crypto";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Data, Effect } from "effect";
import { z } from "zod";

import {
  includesGithubAccount,
  isGithubUserId,
  normalizeGithubUsername,
} from "../access";

import { inMembershipTransaction, inTransaction } from "./transaction";

import type { AccessPolicy } from "../access";

const epochSchema = z.coerce.number().finite();

const oauthClientRowSchema = z.object({
  client_id: z.string().min(1),
  redirect_uris: z.array(z.string().url()),
  client_name: z.string().nullable(),
  created_at: z.coerce.date(),
});

const authorizationCodeRowSchema = z.object({
  client_id: z.string().min(1),
  connection_id: z.string().min(1),
  redirect_uri: z.string().url(),
  resource: z.string().url(),
  scopes: z.string().min(1),
  code_challenge: z.string().min(1),
});

const refreshTokenRowSchema = z.object({
  client_id: z.string().min(1),
  connection_id: z.string().min(1),
  resource: z.string().url(),
  scopes: z.string().min(1),
});

const refreshTokenRotationRowSchema = refreshTokenRowSchema.extend({
  family_id: z.string().min(1),
  is_used: z.boolean(),
  is_revoked: z.boolean(),
  is_expired: z.boolean(),
});

const accessSessionRowSchema = refreshTokenRowSchema.extend({
  expires_at_epoch: epochSchema,
});

const appUserRowSchema = z.object({
  id: z.string().uuid(),
  clerk_user_id: z.string().min(1),
  github_username: z.string().min(1).nullable(),
  github_user_id: z.string().min(1).nullable(),
  role: z.enum(["admin", "member"]),
  status: z.enum(["active", "revoked"]),
});

const inviteRowSchema = z.object({
  id: z.string().uuid(),
  github_username: z.string().min(1).nullable(),
  status: z.enum(["pending", "accepted", "revoked"]),
  expires_at_epoch: epochSchema,
  accepted_at_epoch: epochSchema.nullable(),
  revoked_at_epoch: epochSchema.nullable(),
  created_at_epoch: epochSchema,
});

const inviteAuthorizationRowSchema = z.object({
  is_usable: z.boolean(),
  is_withdrawn: z.boolean(),
});

const inviteTargetRowSchema = z.object({
  github_username: z.string().min(1).nullable(),
  accepted_by_user_id: z.string().uuid().nullable(),
});

const teslaConnectionRowSchema = z.object({
  id: z.string().min(1),
  access_token_encrypted: z.string().min(1),
  refresh_token_encrypted: z.string().min(1),
  token_version: z.coerce.number().int().positive(),
  scopes: z.string().min(1),
  expires_at_epoch: epochSchema,
});

class StoreDecodeError extends Data.TaggedError("StoreDecodeError")<{
  entity: string;
  message: string;
}> {}

interface OAuthClient {
  clientId: string;
  redirectUris: string[];
  clientName: string | null;
  createdAt: Date;
}

export interface AuthorizationCodeRecord {
  clientId: string;
  connectionId: string;
  redirectUri: string;
  resource: string;
  scopes: string;
  codeChallenge: string;
}

export interface OAuthTokenRecord {
  clientId: string;
  connectionId: string;
  resource: string;
  scopes: string;
}

interface AccessSession extends OAuthTokenRecord {
  expiresAtEpoch: number;
}

export interface AppUser {
  id: string;
  clerkUserId: string;
  /** Null while another account ID holds this person's current username. */
  githubUsername: string | null;
  githubUserId: string | null;
  role: "admin" | "member";
  status: "active" | "revoked";
}

interface GithubIdentity {
  clerkUserId: string;
  githubUserId: string;
  githubUsername: string;
}

type MemberAuthorization =
  | { status: "authorized"; user: AppUser }
  | { status: "not_invited" }
  | { status: "identity_conflict" };

/**
 * `revoked`: an active member lost access. `inactive`: no active member
 * matched, so only invites and leftover sessions changed. `protected`: the
 * member is an administrator in the current settings and nothing changed.
 */
export type RevocationOutcome =
  "revoked" | "inactive" | "protected" | "not_found";

export interface Invite {
  id: string;
  /**
   * A GitHub username, or a GitHub account ID when it is all digits. Null on
   * invites from before GitHub accounts were recorded.
   */
  githubAccount: string | null;
  status: "pending" | "accepted" | "revoked";
  expiresAtEpoch: number;
  acceptedAtEpoch: number | null;
  /** The latest withdrawal, also after the invite is saved again. */
  revokedAtEpoch: number | null;
  createdAtEpoch: number;
}

export interface TeslaConnection {
  id: string;
  accessTokenEncrypted: string;
  refreshTokenEncrypted: string;
  tokenVersion: number;
  scopes: string;
  expiresAtEpoch: number;
}

export interface OAuthTokenMaterial {
  accessTokenHash: string;
  refreshTokenHash: string;
  accessExpiresAtEpoch: number;
  refreshExpiresAtEpoch: number;
}

type RefreshTokenRotation =
  | { status: "rotated"; record: OAuthTokenRecord }
  | { status: "replayed" }
  | { status: "invalid" };

export const registerOAuthClient = (
  clientId: string,
  redirectUris: string[],
  clientName: string | null,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      INSERT INTO oauth_clients (client_id, redirect_uris, client_name)
      VALUES (${clientId}, ${JSON.stringify(redirectUris)}::jsonb, ${clientName})
    `;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.oauth_client.register", {
      attributes: { "oauth.client_id": clientId },
    }),
  );

export const getOAuthClient = (clientId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT client_id, redirect_uris, client_name, created_at
      FROM oauth_clients
      WHERE client_id = ${clientId}
      LIMIT 1
    `;
    const row = yield* decodeOptional(
      oauthClientRowSchema,
      rows[0],
      "oauth_client",
    );
    if (!row) {
      return null;
    }
    return {
      clientId: row.client_id,
      redirectUris: row.redirect_uris,
      clientName: row.client_name,
      createdAt: row.created_at,
    } satisfies OAuthClient;
  }).pipe(
    inTransaction,
    Effect.withSpan("db.oauth_client.get", {
      attributes: { "oauth.client_id": clientId },
    }),
  );

/** Whether this person is still the active member behind a pending connection. */
export const isActiveMember = (userId: string, clerkUserId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT id
      FROM app_users
      WHERE id = ${userId} AND clerk_user_id = ${clerkUserId} AND status = 'active'
      FOR SHARE
    `;
    return rows.length === 1;
  }).pipe(inTransaction, Effect.withSpan("db.identity.is_active_member"));

/**
 * Stores a Tesla connection and its authorization code. Returns false without
 * storing anything when the member lost access in the meantime.
 */
export const completeTeslaAuthorization = (
  connection: TeslaConnection,
  userId: string,
  clerkUserId: string,
  codeHash: string,
  record: AuthorizationCodeRecord,
  codeExpiresAtEpoch: number,
  auditEventId: string,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    return yield* inTransaction(
      Effect.gen(function* () {
        if (!(yield* isActiveMember(userId, clerkUserId))) {
          return false;
        }
        yield* sql`
          INSERT INTO tesla_connections (
            id, user_id, access_token_encrypted, refresh_token_encrypted, token_version, scopes,
            expires_at
          ) VALUES (
            ${connection.id}, ${userId}, ${connection.accessTokenEncrypted},
            ${connection.refreshTokenEncrypted}, ${connection.tokenVersion}, ${connection.scopes},
            TO_TIMESTAMP(${connection.expiresAtEpoch})
          )
        `;
        yield* sql`
          INSERT INTO oauth_authorization_codes (
            code_hash, client_id, connection_id, redirect_uri, resource, scopes,
            code_challenge, expires_at
          ) VALUES (
            ${codeHash}, ${record.clientId}, ${connection.id}, ${record.redirectUri},
            ${record.resource}, ${record.scopes}, ${record.codeChallenge},
            TO_TIMESTAMP(${codeExpiresAtEpoch})
          )
        `;
        yield* sql`
          INSERT INTO audit_events (id, connection_id, event_type, details)
          VALUES (
            ${auditEventId}, ${connection.id}, 'tesla.oauth.connected',
            ${JSON.stringify({ clientId: record.clientId, scopes: record.scopes })}::jsonb
          )
        `;
        return true;
      }),
    );
  }).pipe(
    Effect.withSpan("db.tesla_authorization.complete", {
      attributes: {
        "oauth.client_id": record.clientId,
        "tesla.connection_id": connection.id,
      },
    }),
  );

export const getTeslaConnection = (connectionId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT
        id,
        access_token_encrypted,
        refresh_token_encrypted,
        token_version,
        scopes,
        EXTRACT(EPOCH FROM expires_at) AS expires_at_epoch
      FROM tesla_connections
      WHERE id = ${connectionId}
      LIMIT 1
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

export const updateTeslaConnectionTokens = (
  connectionId: string,
  expectedVersion: number,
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
        updated_at = NOW()
      WHERE id = ${connectionId} AND token_version = ${expectedVersion}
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

export const exchangeAuthorizationCodeForTokens = (
  codeHash: string,
  clientId: string,
  redirectUri: string,
  resource: string,
  codeChallenge: string,
  tokens: OAuthTokenMaterial,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    return yield* inTransaction(
      Effect.gen(function* () {
        // Locking the member before the code makes a concurrent revocation
        // finish entirely before or entirely after this exchange.
        const members = yield* sql<Record<string, unknown>>`
          SELECT au.id
          FROM oauth_authorization_codes oac
          INNER JOIN tesla_connections tc ON tc.id = oac.connection_id
          INNER JOIN app_users au ON au.id = tc.user_id AND au.status = 'active'
          WHERE oac.code_hash = ${codeHash}
          FOR SHARE OF au
        `;
        if (members.length === 0) {
          return null;
        }
        const rows = yield* sql<Record<string, unknown>>`
          UPDATE oauth_authorization_codes
          SET used_at = NOW()
          WHERE code_hash = ${codeHash}
            AND client_id = ${clientId}
            AND redirect_uri = ${redirectUri}
            AND resource = ${resource}
            AND code_challenge = ${codeChallenge}
            AND used_at IS NULL
            AND expires_at > NOW()
          RETURNING client_id, connection_id, redirect_uri, resource, scopes, code_challenge
        `;
        const row = yield* decodeOptional(
          authorizationCodeRowSchema,
          rows[0],
          "oauth_code",
        );
        if (!row) {
          return null;
        }
        const record: OAuthTokenRecord = {
          clientId: row.client_id,
          connectionId: row.connection_id,
          resource: row.resource,
          scopes: row.scopes,
        };
        yield* sql`
          INSERT INTO oauth_access_tokens (
            token_hash, client_id, connection_id, resource, scopes, family_id, expires_at
          ) VALUES (
            ${tokens.accessTokenHash}, ${record.clientId}, ${record.connectionId},
            ${record.resource}, ${record.scopes}, ${tokens.refreshTokenHash},
            TO_TIMESTAMP(${tokens.accessExpiresAtEpoch})
          )
        `;
        yield* sql`
          INSERT INTO oauth_refresh_tokens (
            token_hash, client_id, connection_id, resource, scopes, family_id, expires_at
          ) VALUES (
            ${tokens.refreshTokenHash}, ${record.clientId}, ${record.connectionId},
            ${record.resource}, ${record.scopes}, ${tokens.refreshTokenHash},
            TO_TIMESTAMP(${tokens.refreshExpiresAtEpoch})
          )
        `;
        return record;
      }),
    );
  }).pipe(
    Effect.withSpan("db.oauth_code.exchange", {
      attributes: { "oauth.client_id": clientId },
    }),
  );

export const rotateRefreshToken = (
  refreshTokenHash: string,
  clientId: string,
  resource: string,
  tokens: OAuthTokenMaterial,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    return yield* inTransaction(
      Effect.gen(function* () {
        // One renewal per member at a time. Handling a reused token ends its
        // whole family, so no other renewal may be adding to that family.
        const members = yield* sql<Record<string, unknown>>`
          SELECT au.id
          FROM oauth_refresh_tokens rt
          INNER JOIN tesla_connections tc ON tc.id = rt.connection_id
          INNER JOIN app_users au ON au.id = tc.user_id AND au.status = 'active'
          WHERE rt.token_hash = ${refreshTokenHash}
          FOR NO KEY UPDATE OF au
        `;
        if (members.length === 0) {
          return { status: "invalid" } satisfies RefreshTokenRotation;
        }
        const rows = yield* sql<Record<string, unknown>>`
          SELECT
            rt.client_id,
            rt.connection_id,
            rt.resource,
            rt.scopes,
            rt.family_id,
            rt.used_at IS NOT NULL AS is_used,
            rt.revoked_at IS NOT NULL AS is_revoked,
            rt.expires_at <= NOW() AS is_expired
          FROM oauth_refresh_tokens rt
          WHERE rt.token_hash = ${refreshTokenHash}
            AND rt.client_id = ${clientId}
            AND rt.resource = ${resource}
          FOR UPDATE
        `;
        const row = yield* decodeOptional(
          refreshTokenRotationRowSchema,
          rows[0],
          "oauth_refresh_token",
        );
        if (!row) {
          return { status: "invalid" } satisfies RefreshTokenRotation;
        }
        if (row.is_used) {
          yield* Effect.all(
            [
              sql`
                UPDATE oauth_refresh_tokens
                SET revoked_at = COALESCE(revoked_at, NOW())
                WHERE family_id = ${row.family_id}
              `,
              sql`
                UPDATE oauth_access_tokens
                SET revoked_at = COALESCE(revoked_at, NOW())
                WHERE family_id = ${row.family_id}
              `,
            ],
            { discard: true },
          );
          return { status: "replayed" } satisfies RefreshTokenRotation;
        }
        if (row.is_revoked || row.is_expired) {
          return { status: "invalid" } satisfies RefreshTokenRotation;
        }
        const record: OAuthTokenRecord = {
          clientId: row.client_id,
          connectionId: row.connection_id,
          resource: row.resource,
          scopes: row.scopes,
        };
        yield* sql`
          UPDATE oauth_refresh_tokens
          SET used_at = NOW(), successor_token_hash = ${tokens.refreshTokenHash}
          WHERE token_hash = ${refreshTokenHash}
        `;
        yield* sql`
          INSERT INTO oauth_access_tokens (
            token_hash, client_id, connection_id, resource, scopes, family_id, expires_at
          ) VALUES (
            ${tokens.accessTokenHash}, ${record.clientId}, ${record.connectionId},
            ${record.resource}, ${record.scopes}, ${row.family_id},
            TO_TIMESTAMP(${tokens.accessExpiresAtEpoch})
          )
        `;
        yield* sql`
          INSERT INTO oauth_refresh_tokens (
            token_hash, client_id, connection_id, resource, scopes, family_id, expires_at
          ) VALUES (
            ${tokens.refreshTokenHash}, ${record.clientId}, ${record.connectionId},
            ${record.resource}, ${record.scopes}, ${row.family_id},
            TO_TIMESTAMP(${tokens.refreshExpiresAtEpoch})
          )
        `;
        return { status: "rotated", record } satisfies RefreshTokenRotation;
      }),
    );
  }).pipe(
    Effect.withSpan("db.oauth_refresh_token.rotate", {
      attributes: { "oauth.client_id": clientId },
    }),
  );

export const getAccessSession = (accessTokenHash: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT
        oat.client_id,
        oat.connection_id,
        oat.resource,
        oat.scopes,
        EXTRACT(EPOCH FROM oat.expires_at) AS expires_at_epoch
      FROM oauth_access_tokens oat
      INNER JOIN tesla_connections tc ON tc.id = oat.connection_id
      INNER JOIN app_users au ON au.id = tc.user_id AND au.status = 'active'
      WHERE oat.token_hash = ${accessTokenHash}
        AND oat.expires_at > NOW()
        AND oat.revoked_at IS NULL
      LIMIT 1
    `;
    const row = yield* decodeOptional(
      accessSessionRowSchema,
      rows[0],
      "oauth_access_token",
    );
    if (!row) {
      return null;
    }
    return {
      clientId: row.client_id,
      connectionId: row.connection_id,
      resource: row.resource,
      scopes: row.scopes,
      expiresAtEpoch: row.expires_at_epoch,
    } satisfies AccessSession;
  }).pipe(inTransaction, Effect.withSpan("db.oauth_access_token.get"));

/**
 * Decides whether a signed-in GitHub account may use Drive and records the
 * member. Accounts are matched by GitHub account ID. A username in the
 * settings or in an invite counts only while no other account ID holds it.
 */
export const authorizeGithubIdentity = (
  newUserId: string,
  identity: GithubIdentity,
  policy: AccessPolicy,
  { adminOnly = false }: { adminOnly?: boolean } = {},
) =>
  Effect.gen(function* () {
    const { clerkUserId, githubUserId, githubUsername } = identity;
    const sql = yield* PgClient.PgClient;
    return yield* inMembershipTransaction(
      Effect.gen(function* () {
        const memberRows = yield* sql<Record<string, unknown>>`
          SELECT id, clerk_user_id, github_username, github_user_id, role, status
          FROM app_users
          WHERE clerk_user_id = ${clerkUserId} OR github_user_id = ${githubUserId}
          ORDER BY id
          FOR UPDATE
        `;
        const members = yield* Effect.forEach(memberRows, decodeAppUser);
        if (
          members.length > 1 ||
          members.some(
            (member) =>
              member.githubUserId !== null &&
              member.githubUserId !== githubUserId,
          )
        ) {
          return { status: "identity_conflict" } satisfies MemberAuthorization;
        }
        const existing = members[0];

        const otherHolders = yield* sql<Record<string, unknown>>`
          SELECT id
          FROM app_users
          WHERE LOWER(github_username) = ${githubUsername}
            AND github_user_id IS DISTINCT FROM ${githubUserId}
            AND id IS DISTINCT FROM ${existing?.id ?? null}
          UNION
          SELECT au.id
          FROM invites i
          INNER JOIN app_users au ON au.id = i.accepted_by_user_id
          WHERE i.github_username = ${githubUsername}
            AND au.github_user_id IS DISTINCT FROM ${githubUserId}
            AND au.id IS DISTINCT FROM ${existing?.id ?? null}
        `;
        const currentUsername =
          otherHolders.length === 0 ? githubUsername : null;
        const usernames = [currentUsername, existing?.githubUsername ?? null];
        const isAdmin = includesGithubAccount(
          policy.admins,
          githubUserId,
          usernames,
        );
        if (adminOnly && !isAdmin) {
          return { status: "not_invited" } satisfies MemberAuthorization;
        }
        const isAllowlisted = includesGithubAccount(
          policy.allowed,
          githubUserId,
          usernames,
        );

        const inviteName =
          currentUsername === null || isGithubUserId(currentUsername)
            ? githubUserId
            : currentUsername;
        const inviteRows =
          isAdmin || existing?.status === "active"
            ? []
            : yield* sql<Record<string, unknown>>`
                WITH matching AS (
                  SELECT status, expires_at, updated_at,
                    CASE WHEN status = 'revoked' THEN updated_at ELSE revoked_at END
                      AS withdrawn_at
                  FROM invites
                  WHERE github_username IN (${githubUserId}, ${inviteName})
                    OR accepted_by_user_id = ${existing?.id ?? null}
                )
                SELECT
                  withdrawn_at IS NOT NULL AS is_withdrawn,
                  status = 'pending' AND expires_at > CLOCK_TIMESTAMP() AND updated_at > ALL (
                    SELECT withdrawn_at FROM matching WHERE withdrawn_at IS NOT NULL
                    UNION ALL
                    SELECT updated_at FROM app_users WHERE id = ${existing?.id ?? null}
                  ) AS is_usable
                FROM matching
              `;
        const invites = yield* Effect.forEach(inviteRows, (row) =>
          decodeRequired(
            inviteAuthorizationRowSchema,
            row,
            "invite_authorization",
          ),
        );
        // Revoked access returns only through an invite saved after the latest
        // revocation, even for someone on the allowlist.
        const isInvited = invites.some((row) => row.is_usable);
        const isWithdrawn = invites.some((row) => row.is_withdrawn);
        const isAuthorized =
          isAdmin ||
          existing?.status === "active" ||
          isInvited ||
          (!existing && isAllowlisted && !isWithdrawn);
        if (!isAuthorized) {
          return { status: "not_invited" } satisfies MemberAuthorization;
        }

        const signInChanged =
          existing !== undefined && existing.clerkUserId !== clerkUserId;
        if (signInChanged) {
          // The same GitHub account arrives with a new sign-in account. That
          // needs a deliberate step: an administrator entry in the settings,
          // or a new invite after a revocation.
          if (!isAdmin && !isInvited) {
            return {
              status: "identity_conflict",
            } satisfies MemberAuthorization;
          }
          yield* revokeMemberSessions(existing.id);
        }

        // A username used in the settings stays bound to the account ID that
        // first used it, even after a rename on GitHub. The member row keeps
        // the one that grants the most, and an accepted invite keeps another.
        const heldUsername = existing?.githubUsername ?? null;
        const knownUsernames = [heldUsername, currentUsername].filter(
          (username) => username !== null,
        );
        const configuredUsernames = [
          ...policy.admins.usernames,
          ...policy.allowed.usernames,
        ].filter((username) => knownUsernames.includes(username));
        const storedUsername =
          configuredUsernames[0] ?? currentUsername ?? heldUsername;
        const otherUsername = configuredUsernames.find(
          (username) => username !== storedUsername,
        );
        const role = isAdmin ? "admin" : "member";
        const userRows = yield* sql<Record<string, unknown>>`
          INSERT INTO app_users (
            id, clerk_user_id, github_username, github_user_id, role, status
          )
          VALUES (
            ${existing?.id ?? newUserId}, ${clerkUserId}, ${storedUsername},
            ${githubUserId}, ${role}, 'active'
          )
          ON CONFLICT (id) DO UPDATE
          SET
            clerk_user_id = EXCLUDED.clerk_user_id,
            github_username = EXCLUDED.github_username,
            github_user_id = EXCLUDED.github_user_id,
            role = EXCLUDED.role,
            status = EXCLUDED.status,
            updated_at = NOW()
          RETURNING id, clerk_user_id, github_username, github_user_id, role, status
        `;
        const user = yield* decodeAppUser(userRows[0]);

        if (otherUsername !== undefined) {
          yield* sql`
            INSERT INTO invites (
              id, github_username, status, expires_at, accepted_by_user_id, accepted_at
            )
            VALUES (
              ${randomUUID()}, ${otherUsername}, 'accepted', NOW(), ${user.id}, NOW()
            )
            ON CONFLICT (github_username) WHERE github_username IS NOT NULL DO UPDATE
            SET accepted_by_user_id = EXCLUDED.accepted_by_user_id
          `;
        }
        // Every open invite for this person becomes theirs and stays with them
        // after a rename.
        yield* sql`
          UPDATE invites
          SET
            status = 'accepted',
            accepted_by_user_id = ${user.id},
            accepted_at = COALESCE(accepted_at, NOW()),
            updated_at = NOW()
          WHERE status = 'pending'
            AND (
              github_username IN (${githubUserId}, ${inviteName})
              OR accepted_by_user_id = ${user.id}
            )
        `;
        return { status: "authorized", user } satisfies MemberAuthorization;
      }),
    );
  }).pipe(
    Effect.annotateSpans({
      "identity.clerk_user_id": identity.clerkUserId,
      "identity.github_user_id": identity.githubUserId,
      "identity.admin_only": adminOnly,
    }),
    Effect.withSpan("db.identity.authorize"),
  );

export const listMembers = (policy: AccessPolicy) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT id, clerk_user_id, github_username, github_user_id, role, status
      FROM app_users
      ORDER BY status, created_at DESC
    `;
    const members = yield* Effect.forEach(rows, decodeAppUser);
    return members.map((member) => ({
      ...member,
      isAdmin: isConfiguredAdmin(member, policy),
    }));
  }).pipe(inTransaction, Effect.withSpan("db.member.list"));

export const listInvites = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const rows = yield* sql<Record<string, unknown>>`
    SELECT
      id,
      github_username,
      status,
      EXTRACT(EPOCH FROM expires_at) AS expires_at_epoch,
      EXTRACT(EPOCH FROM accepted_at) AS accepted_at_epoch,
      EXTRACT(EPOCH FROM revoked_at) AS revoked_at_epoch,
      EXTRACT(EPOCH FROM created_at) AS created_at_epoch
    FROM invites
    ORDER BY created_at DESC
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeRequired(inviteRowSchema, row, "invite").pipe(Effect.map(toInvite)),
  );
}).pipe(inTransaction, Effect.withSpan("db.invite.list"));

/**
 * Invites a GitHub username or account ID. Inviting an active member again
 * only moves the expiry date. A revoked member regains access at the next
 * sign-in. An earlier withdrawal stays recorded, so that older invites for the
 * same person never work again.
 */
export const createInvite = (
  inviteId: string,
  githubAccount: string,
  expiresAtEpoch: number,
  auditEventId: string,
  createdByClerkUserId: string,
  githubAccountFingerprint: string,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    return yield* inMembershipTransaction(
      Effect.gen(function* () {
        const previous = yield* getInviteTarget(inviteId, githubAccount);
        const member = yield* lockInvitedMember(
          githubAccount,
          previous?.accepted_by_user_id ?? null,
        );
        const status = member?.status === "active" ? "accepted" : "pending";
        const rows = yield* sql<Record<string, unknown>>`
          INSERT INTO invites (
            id, github_username, status, expires_at, accepted_by_user_id, accepted_at,
            updated_at
          )
          VALUES (
            ${inviteId}, ${githubAccount}, ${status}, TO_TIMESTAMP(${expiresAtEpoch}),
            ${member?.id ?? null},
            CASE WHEN ${status} = 'accepted' THEN NOW() END, CLOCK_TIMESTAMP()
          )
          ON CONFLICT (github_username) WHERE github_username IS NOT NULL DO UPDATE
          SET
            status = EXCLUDED.status,
            expires_at = EXCLUDED.expires_at,
            accepted_by_user_id = EXCLUDED.accepted_by_user_id,
            accepted_at = CASE
              WHEN EXCLUDED.status = 'accepted'
                THEN COALESCE(invites.accepted_at, EXCLUDED.accepted_at)
            END,
            updated_at = EXCLUDED.updated_at
          RETURNING
            id,
            github_username,
            status,
            EXTRACT(EPOCH FROM expires_at) AS expires_at_epoch,
            EXTRACT(EPOCH FROM accepted_at) AS accepted_at_epoch,
            EXTRACT(EPOCH FROM revoked_at) AS revoked_at_epoch,
            EXTRACT(EPOCH FROM created_at) AS created_at_epoch
        `;
        const invite = yield* decodeRequired(
          inviteRowSchema,
          rows[0],
          "invite",
        );
        yield* sql`
          INSERT INTO audit_events (id, connection_id, event_type, details)
          VALUES (
            ${auditEventId},
            NULL,
            'invite.created',
            ${JSON.stringify({
              createdByClerkUserId,
              githubAccountFingerprint,
              userId: member?.id ?? null,
            })}::jsonb
          )
        `;
        return toInvite(invite);
      }),
    );
  }).pipe(
    Effect.annotateSpans({
      "invite.github_account_fingerprint": githubAccountFingerprint,
    }),
    Effect.withSpan("db.invite.create"),
  );

/** Withdraws an invite and revokes the member it belongs to. */
export const revokeInvite = (
  inviteId: string,
  auditEventId: string,
  revokedByClerkUserId: string,
  policy: AccessPolicy,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    return yield* inMembershipTransaction(
      Effect.gen(function* () {
        const target = yield* getInviteTarget(inviteId, null);
        if (!target) {
          return "not_found" satisfies RevocationOutcome;
        }
        const member = yield* lockInvitedMember(
          target.github_username,
          target.accepted_by_user_id,
        );
        if (member && isConfiguredAdmin(member, policy)) {
          return "protected" satisfies RevocationOutcome;
        }
        yield* sql`
          UPDATE invites
          SET
            status = 'revoked',
            revoked_at = CLOCK_TIMESTAMP(),
            updated_at = CLOCK_TIMESTAMP()
          WHERE id = ${inviteId}
        `;
        return yield* revokeLockedMember(member, {
          auditEventId,
          inviteId,
          revokedByClerkUserId,
        });
      }),
    );
  }).pipe(
    Effect.annotateSpans({ "invite.id": inviteId }),
    Effect.withSpan("db.invite.revoke"),
  );

export const revokeMember = (
  userId: string,
  auditEventId: string,
  revokedByClerkUserId: string,
  policy: AccessPolicy,
) =>
  inMembershipTransaction(
    Effect.gen(function* () {
      const member = yield* lockMember(userId);
      if (!member) {
        return "not_found" satisfies RevocationOutcome;
      }
      if (isConfiguredAdmin(member, policy)) {
        return "protected" satisfies RevocationOutcome;
      }
      return yield* revokeLockedMember(member, {
        auditEventId,
        inviteId: null,
        revokedByClerkUserId,
      });
    }),
  ).pipe(
    Effect.annotateSpans({ "identity.user_id": userId }),
    Effect.withSpan("db.member.revoke"),
  );

const getInviteTarget = (inviteId: string, githubAccount: string | null) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT github_username, accepted_by_user_id
      FROM invites
      WHERE id = ${inviteId} OR github_username = ${githubAccount}
      LIMIT 1
    `;
    return yield* decodeOptional(inviteTargetRowSchema, rows[0], "invite");
  });

const lockMember = (userId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT id, clerk_user_id, github_username, github_user_id, role, status
      FROM app_users
      WHERE id = ${userId}
      FOR UPDATE
    `;
    return rows[0] === undefined ? null : yield* decodeAppUser(rows[0]);
  });

/**
 * Finds the member behind an invite by the recorded link, or by GitHub account
 * ID or username when the invite has no link.
 */
const lockInvitedMember = (
  githubAccount: string | null,
  acceptedByUserId: string | null,
) =>
  Effect.gen(function* () {
    if (acceptedByUserId !== null) {
      return yield* lockMember(acceptedByUserId);
    }
    if (githubAccount === null) {
      return null;
    }
    const sql = yield* PgClient.PgClient;
    const rows = yield* sql<Record<string, unknown>>`
      SELECT id, clerk_user_id, github_username, github_user_id, role, status
      FROM app_users
      WHERE ${
        isGithubUserId(githubAccount)
          ? sql`github_user_id = ${githubAccount}`
          : sql`LOWER(github_username) = ${normalizeGithubUsername(githubAccount)}`
      }
      FOR UPDATE
    `;
    return rows[0] === undefined ? null : yield* decodeAppUser(rows[0]);
  });

const revokeLockedMember = (
  member: AppUser | null,
  event: {
    auditEventId: string;
    inviteId: string | null;
    revokedByClerkUserId: string;
  },
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    if (member) {
      // An invite made only of digits is for an account ID, not a username.
      const username = member.githubUsername?.toLowerCase() ?? null;
      const inviteName =
        username === null || isGithubUserId(username) ? null : username;
      yield* sql`
        UPDATE app_users
        SET status = 'revoked', updated_at = CLOCK_TIMESTAMP()
        WHERE id = ${member.id}
      `;
      yield* sql`
        UPDATE invites
        SET
          status = 'revoked',
          revoked_at = CLOCK_TIMESTAMP(),
          updated_at = CLOCK_TIMESTAMP()
        WHERE status <> 'revoked'
          AND (
            accepted_by_user_id = ${member.id}
            OR (
              accepted_by_user_id IS NULL
              AND github_username IN (${member.githubUserId}, ${inviteName})
            )
          )
      `;
      yield* revokeMemberSessions(member.id);
    }
    const outcome =
      member?.status === "active"
        ? ("revoked" satisfies RevocationOutcome)
        : ("inactive" satisfies RevocationOutcome);
    yield* sql`
      INSERT INTO audit_events (id, connection_id, event_type, details)
      VALUES (
        ${event.auditEventId},
        NULL,
        ${event.inviteId === null ? "member.revoked" : "invite.revoked"},
        ${JSON.stringify({
          inviteId: event.inviteId,
          outcome,
          revokedByClerkUserId: event.revokedByClerkUserId,
          userId: member?.id ?? null,
        })}::jsonb
      )
    `;
    return outcome;
  });

/** Ends every MCP session of a member and spends their unused codes. */
const revokeMemberSessions = (userId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      UPDATE oauth_authorization_codes
      SET used_at = NOW()
      WHERE used_at IS NULL
        AND connection_id IN (SELECT id FROM tesla_connections WHERE user_id = ${userId})
    `;
    yield* sql`
      UPDATE oauth_refresh_tokens
      SET revoked_at = NOW()
      WHERE revoked_at IS NULL
        AND connection_id IN (SELECT id FROM tesla_connections WHERE user_id = ${userId})
    `;
    yield* sql`
      UPDATE oauth_access_tokens
      SET revoked_at = NOW()
      WHERE revoked_at IS NULL
        AND connection_id IN (SELECT id FROM tesla_connections WHERE user_id = ${userId})
    `;
  });

// The stored role only records the last sign-in. Current settings decide who
// is an administrator.
function isConfiguredAdmin(member: AppUser, policy: AccessPolicy): boolean {
  return includesGithubAccount(policy.admins, member.githubUserId, [
    member.githubUsername,
  ]);
}

function decodeOptional<A>(
  schema: z.ZodType<A>,
  value: unknown,
  entity: string,
) {
  if (value === undefined) {
    return Effect.succeed<A | null>(null);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return Effect.fail(
      new StoreDecodeError({
        entity,
        message: parsed.error.issues.map((issue) => issue.message).join("; "),
      }),
    );
  }
  return Effect.succeed<A | null>(parsed.data);
}

function decodeRequired<A>(
  schema: z.ZodType<A>,
  value: unknown,
  entity: string,
) {
  if (value === undefined) {
    return Effect.fail(
      new StoreDecodeError({
        entity,
        message: "The database returned no row.",
      }),
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return Effect.fail(
      new StoreDecodeError({
        entity,
        message: parsed.error.issues.map((issue) => issue.message).join("; "),
      }),
    );
  }
  return Effect.succeed(parsed.data);
}

function decodeAppUser(row: unknown) {
  return decodeRequired(appUserRowSchema, row, "app_user").pipe(
    Effect.map(toAppUser),
  );
}

function toAppUser(row: z.infer<typeof appUserRowSchema>): AppUser {
  return {
    id: row.id,
    clerkUserId: row.clerk_user_id,
    githubUsername: row.github_username,
    githubUserId: row.github_user_id,
    role: row.role,
    status: row.status,
  };
}

function toInvite(row: z.infer<typeof inviteRowSchema>): Invite {
  return {
    id: row.id,
    githubAccount: row.github_username,
    status: row.status,
    expiresAtEpoch: row.expires_at_epoch,
    acceptedAtEpoch: row.accepted_at_epoch,
    revokedAtEpoch: row.revoked_at_epoch,
    createdAtEpoch: row.created_at_epoch,
  };
}
