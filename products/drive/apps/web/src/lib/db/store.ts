import { randomUUID } from "node:crypto";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";
import { z } from "zod";

import {
  includesGithubAccount,
  isGithubUserId,
  normalizeGithubUsername,
} from "../access";

import { recordAuditEvent } from "./audit";
import { endConnections } from "./connections";
import { decodeOptional, decodeRequired } from "./decode";
import { inMembershipTransaction, inTransaction } from "./transaction";

import type { AccessPolicy } from "../access";

const epochSchema = z.coerce.number().finite();

const oauthClientRowSchema = z.object({
  client_id: z.string().min(1),
  redirect_uris: z.array(z.string().url()),
  client_name: z.string().nullable(),
  created_at: z.coerce.date(),
});

const appUserRowSchema = z.object({
  id: z.string().uuid(),
  clerk_user_id: z.string().min(1),
  github_username: z.string().min(1).nullable(),
  github_user_id: z.string().min(1).nullable(),
  role: z.enum(["admin", "member"]),
  status: z.enum(["active", "revoked"]),
  authorization_generation: z.coerce.number().int().positive(),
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

interface OAuthClient {
  clientId: string;
  redirectUris: string[];
  clientName: string | null;
  createdAt: Date;
}

export interface AppUser {
  id: string;
  clerkUserId: string;
  /** Null while another account ID holds this person's current username. */
  githubUsername: string | null;
  githubUserId: string | null;
  role: "admin" | "member";
  status: "active" | "revoked";
  authorizationGeneration: number;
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
          SELECT id, clerk_user_id, github_username, github_user_id, role, status,
            authorization_generation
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
          yield* endMemberAccess(existing.id);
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
          RETURNING id, clerk_user_id, github_username, github_user_id, role, status,
            authorization_generation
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
      SELECT id, clerk_user_id, github_username, github_user_id, role, status,
            authorization_generation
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
        yield* recordAuditEvent({
          type: "invite.created",
          userId: member?.id ?? null,
          details: { createdByClerkUserId, githubAccountFingerprint },
        });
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
      SELECT id, clerk_user_id, github_username, github_user_id, role, status,
            authorization_generation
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
      SELECT id, clerk_user_id, github_username, github_user_id, role, status,
            authorization_generation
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
      yield* endMemberAccess(member.id);
    }
    const outcome =
      member?.status === "active"
        ? ("revoked" satisfies RevocationOutcome)
        : ("inactive" satisfies RevocationOutcome);
    yield* recordAuditEvent({
      type: event.inviteId === null ? "member.revoked" : "invite.revoked",
      userId: member?.id ?? null,
      details: {
        inviteId: event.inviteId,
        outcome,
        revokedByClerkUserId: event.revokedByClerkUserId,
      },
    });
    return outcome;
  });

/**
 * Moves a member to a new authorization generation, which ends every pending
 * request and session, and ends their Tesla connections.
 */
const endMemberAccess = (userId: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`
      UPDATE app_users
      SET authorization_generation = authorization_generation + 1
      WHERE id = ${userId}
    `;
    yield* endConnections(sql`user_id = ${userId}`);
  });

// The stored role only records the last sign-in. Current settings decide who
// is an administrator.
function isConfiguredAdmin(member: AppUser, policy: AccessPolicy): boolean {
  return includesGithubAccount(policy.admins, member.githubUserId, [
    member.githubUsername,
  ]);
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
    authorizationGeneration: row.authorization_generation,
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
