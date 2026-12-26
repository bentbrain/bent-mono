import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";

import { POST as mcp } from "@/app/mcp/route";
import { hashToken } from "@/lib/crypto";
import {
  listInvites,
  listMembers,
  revokeInvite,
  revokeMember,
  rotateRefreshToken,
} from "@/lib/db/store";
import { runApp } from "@/lib/runtime";

import {
  authorize,
  authorizedUserId,
  connect,
  epoch,
  invite,
  linkTesla,
  mcpRequest,
  mcpResource,
  overlap,
  person,
  query,
  redeemCode,
  settings,
  setupDrive,
  toolCall,
} from "./support/drive";

import type { Person } from "./support/drive";

setupDrive();

const revokeByInvite = (inviteId: string, policy = settings) =>
  runApp(revokeInvite(inviteId, randomUUID(), "user_admin", policy));
const revokeByMember = (userId: string, policy = settings) =>
  runApp(revokeMember(userId, randomUUID(), "user_admin", policy));
const readStatus = async (accessToken: string) =>
  (await mcp(mcpRequest(accessToken, toolCall()))).status;
const refresh = async (clientId: string, usedToken: string) => {
  const accessToken = `access_${randomUUID()}`;
  const refreshToken = `refresh_${randomUUID()}`;
  const { status } = await runApp(
    rotateRefreshToken(hashToken(usedToken), clientId, mcpResource, {
      accessTokenHash: hashToken(accessToken),
      refreshTokenHash: hashToken(refreshToken),
      accessExpiresAtEpoch: epoch() + 60,
      refreshExpiresAtEpoch: epoch() + 60,
    }),
  );
  return { status, accessToken, refreshToken };
};
const holdRefreshToken = (refreshToken: string) =>
  `SELECT 1 FROM oauth_refresh_tokens WHERE token_hash = '${hashToken(refreshToken)}' FOR UPDATE`;
const holdInvite = (inviteId: string) =>
  `SELECT 1 FROM invites WHERE id = '${inviteId}' FOR UPDATE`;
const inviteFor = async (account: string) =>
  (await runApp(listInvites)).find((item) => item.githubAccount === account);

void test("revoking an invite ends the member's sessions", async () => {
  const friend = person("friend", "101");
  const { id } = await invite("friend");
  const session = await connect(friend);
  assert.equal(await readStatus(session.accessToken), 200);

  assert.equal(await revokeByInvite(id), "revoked");
  assert.equal(await readStatus(session.accessToken), 401);
  assert.equal(
    (await refresh(session.clientId, session.refreshToken)).status,
    "invalid",
  );
  assert.equal((await authorize(friend)).status, "not_invited");
});

void test("re-inviting an active member keeps the link that revocation uses", async () => {
  const member = person("extended", "102");
  await invite("extended");
  const session = await connect(member);

  const extended = await invite("extended", 30);
  assert.equal(extended.status, "accepted");
  await authorize(member);
  assert.equal(await revokeByInvite(extended.id), "revoked");
  assert.equal(await readStatus(session.accessToken), 401);
});

void test("an invite without a recorded link still revokes its member", async () => {
  for (const [name, id] of [
    ["unlinked", "103"],
    ["Unlinked-By-Id", "104"],
  ] as const) {
    const account = name === "unlinked" ? name : id;
    const { id: inviteId } = await invite(account);
    const session = await connect(person(name.toLowerCase(), id));
    await query(
      "UPDATE invites SET accepted_by_user_id = NULL, status = 'pending' WHERE id = $1",
      [inviteId],
    );
    assert.equal(await revokeByInvite(inviteId), "revoked");
    assert.equal(await readStatus(session.accessToken), 401);
  }
});

void test("revocation reports when no active member matched", async () => {
  const { id } = await invite("never-joined");
  assert.equal(await revokeByInvite(id), "inactive");
  assert.equal(await revokeByInvite(randomUUID()), "not_found");
  assert.equal(await revokeByMember(randomUUID()), "not_found");
});

void test("current settings decide who is a protected administrator", async () => {
  const former = person("former-admin", "105");
  const policy = {
    ...settings,
    admins: { ids: ["105"], usernames: [] },
  };
  const { id } = await invite("former-admin");
  const session = await connect(former);
  await authorizedUserId(former, policy);

  assert.equal(await revokeByInvite(id, policy), "protected");
  assert.equal((await inviteFor("former-admin"))?.status, "accepted");
  assert.equal(await readStatus(session.accessToken), 200);

  assert.equal(await revokeByInvite(id), "revoked");
  assert.equal(await readStatus(session.accessToken), 401);
});

void test("an allowlisted member stays revoked until they are invited again", async () => {
  const listed = person("listed", "106");
  const session = await connect(listed);
  assert.equal(await revokeByMember(session.userId), "revoked");
  assert.equal(await readStatus(session.accessToken), 401);
  assert.equal((await authorize(listed)).status, "not_invited");

  await invite("listed");
  assert.equal((await authorize(listed)).status, "authorized");
  assert.equal(await readStatus(session.accessToken), 401);
});

void test("a withdrawn invite outranks the allowlist for a new account", async () => {
  const policy = {
    ...settings,
    allowed: { ids: ["107"], usernames: [] },
  };
  const { id } = await invite("107");
  await revokeByInvite(id);
  assert.equal(
    (await authorize(person("late-joiner", "107"), policy)).status,
    "not_invited",
  );
});

void test("revocation covers unused codes and pending connections", async () => {
  const member = person("mid-flow", "108");
  await invite("mid-flow");
  const userId = await authorizedUserId(member);
  const link = await linkTesla(userId, member.clerkUserId);
  assert.equal(await revokeByMember(userId), "revoked");
  assert.equal(await redeemCode(link.clientId, link.code), null);
  assert.equal((await linkTesla(userId, member.clerkUserId)).completed, false);

  await invite("mid-flow");
  await authorizedUserId(member);
  assert.equal(await redeemCode(link.clientId, link.code), null);
});

void test("members are matched by GitHub account ID after a rename", async () => {
  await invite("old-name");
  const userId = await authorizedUserId(person("old-name", "109"));
  assert.equal(await authorizedUserId(person("new-name", "109")), userId);
  const members = await runApp(listMembers(settings));
  assert.equal(
    members.find((member) => member.id === userId)?.githubUsername,
    "new-name",
  );
});

void test("a username bound to one account ID does not match another", async () => {
  const owner = person("owner", "110");
  const ownerId = await authorizedUserId(owner);
  assert.equal((await authorize(person("owner", "111"))).status, "not_invited");

  // The settings keep meaning the first account, also after it is renamed.
  assert.equal(await authorizedUserId(person("owner-renamed", "110")), ownerId);
  assert.equal((await authorize(person("owner", "111"))).status, "not_invited");
  const admin = (await runApp(listMembers(settings))).find(
    (member) => member.id === ownerId,
  );
  assert.equal(admin?.isAdmin, true);

  // An invite for the account ID still works while the name is taken.
  await invite("111");
  assert.equal(
    (await authorize(person("owner", "111"))).user?.githubUsername,
    null,
  );
});

void test("an accepted invite stays with the account that accepted it", async () => {
  await invite("handle");
  await authorizedUserId(person("handle", "112"));
  await authorizedUserId(person("handle-renamed", "112"));
  await invite("handle");
  assert.equal(
    (await authorize(person("handle", "113"))).status,
    "not_invited",
  );
});

void test("numeric entries match account IDs and never usernames", async () => {
  const policy = {
    admins: { ids: ["114"], usernames: [] },
    allowed: { ids: ["115"], usernames: [] },
  };
  assert.equal(
    (await authorize(person("anyone", "114"), policy)).user?.role,
    "admin",
  );
  assert.equal(
    (await authorize(person("someone", "115"), policy)).user?.role,
    "member",
  );
  assert.equal(
    (await authorize(person("115", "116"), policy)).status,
    "not_invited",
  );
  await invite("117");
  assert.equal((await authorize(person("117", "118"))).status, "not_invited");
});

void test("a sign-in that contradicts the recorded account is refused", async () => {
  await invite("paired");
  const member = person("paired", "119");
  const session = await connect(member);

  const otherGithub = { ...member, github: { id: "120", username: "paired" } };
  assert.equal((await authorize(otherGithub)).status, "identity_conflict");
  const otherSignIn = { ...member, clerkUserId: "user_recreated" };
  assert.equal((await authorize(otherSignIn)).status, "identity_conflict");
  assert.equal(await readStatus(session.accessToken), 200);

  // Revoking and inviting again is the deliberate way to accept the change.
  await revokeByMember(session.userId);
  await invite("paired");
  assert.equal((await authorize(otherSignIn)).user?.id, session.userId);
  assert.equal(await readStatus(session.accessToken), 401);
});

void test("an administrator can return with a recreated sign-in account", async () => {
  const policy = { ...settings, admins: { ids: ["121"], usernames: [] } };
  const admin = person("lead", "121");
  const userId = await authorizedUserId(admin, policy);
  const recreated = { ...admin, clerkUserId: "user_lead_recreated" };
  assert.equal(await authorizedUserId(recreated, policy), userId);
});

void test("a rename between two configured usernames keeps both bound", async () => {
  const policy = {
    admins: { ids: [], usernames: ["chief"] },
    allowed: { ids: [], usernames: ["first-name"] },
  };
  const member = person("first-name", "122");
  const userId = await authorizedUserId(member, policy);
  const renamed = person("chief", "122");
  assert.equal((await authorize(renamed, policy)).user?.role, "admin");
  assert.equal(await revokeByMember(userId, policy), "protected");

  for (const username of ["chief", "first-name"]) {
    assert.equal(
      (await authorize(person(username, "123"), policy)).status,
      "not_invited",
    );
  }
});

void test("an invite from before a revocation does not restore access", async () => {
  const policy = {
    ...settings,
    allowed: { ids: [], usernames: ["pinned"] },
  };
  const userId = await authorizedUserId(person("pinned", "124"), policy);
  const renamed = person("pinned-renamed", "124");
  await authorizedUserId(renamed, policy);
  await invite("pinned-renamed");
  assert.equal(await revokeByMember(userId, policy), "revoked");
  assert.equal((await authorize(renamed, policy)).status, "not_invited");

  await invite("pinned-renamed");
  assert.equal(await authorizedUserId(renamed, policy), userId);
});

void test("an invite saved while a revocation waits does not restore access", async () => {
  const policy = {
    ...settings,
    allowed: { ids: [], usernames: ["steady"] },
  };
  const userId = await authorizedUserId(person("steady", "125"), policy);
  const renamed = person("steady-renamed", "125");
  await authorizedUserId(renamed, policy);

  let revocation: Promise<string> | undefined;
  await runApp(
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`SELECT id FROM app_users WHERE id = ${userId} FOR UPDATE`;
          revocation = revokeByMember(userId, policy);
          let waiting: readonly unknown[] = [];
          while (waiting.length === 0) {
            yield* Effect.sleep("20 millis");
            waiting = yield* sql`
              SELECT pid FROM pg_locks WHERE NOT granted
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            `;
          }
          yield* sql`
            INSERT INTO invites (id, github_username, expires_at, updated_at)
            VALUES (
              ${randomUUID()}, 'steady-renamed', NOW() + INTERVAL '1 day',
              CLOCK_TIMESTAMP()
            )
          `;
        }),
      );
    }),
  );
  assert.equal(await revocation, "revoked");
  assert.equal((await authorize(renamed, policy)).status, "not_invited");
});

void test("reuse during a renewal also ends the renewed session", async () => {
  await invite("renews-first");
  const session = await connect(person("renews-first", "126"));
  const second = await refresh(session.clientId, session.refreshToken);

  const [renewal, reuse] = await overlap(
    holdRefreshToken(second.refreshToken),
    () => refresh(session.clientId, second.refreshToken),
    () => refresh(session.clientId, session.refreshToken),
  );
  assert.equal(renewal.status, "rotated");
  assert.equal(reuse.status, "replayed");
  assert.equal(await readStatus(renewal.accessToken), 401);
  assert.equal(
    (await refresh(session.clientId, renewal.refreshToken)).status,
    "invalid",
  );
});

void test("a renewal during reuse handling is refused", async () => {
  await invite("reuses-first");
  const session = await connect(person("reuses-first", "127"));
  const second = await refresh(session.clientId, session.refreshToken);
  const third = await refresh(session.clientId, second.refreshToken);

  const [reuse, renewal] = await overlap(
    holdRefreshToken(second.refreshToken),
    () => refresh(session.clientId, session.refreshToken),
    () => refresh(session.clientId, third.refreshToken),
  );
  assert.equal(reuse.status, "replayed");
  assert.equal(await readStatus(third.accessToken), 401);
  assert.equal(await readStatus(renewal.accessToken), 401);
  assert.equal(
    (await refresh(session.clientId, renewal.refreshToken)).status,
    "invalid",
  );
  assert.equal(renewal.status, "invalid");
});

void test("a revocation waits for a code exchange and ends its session", async () => {
  const member = person("exchanging", "128");
  await invite("exchanging");
  const userId = await authorizedUserId(member);
  const link = await linkTesla(userId, member.clerkUserId);

  const [tokens, outcome] = await overlap(
    "LOCK TABLE oauth_authorization_codes IN SHARE MODE",
    () => redeemCode(link.clientId, link.code),
    () => revokeByMember(userId),
  );
  assert.ok(tokens);
  assert.equal(outcome, "revoked");
  assert.equal(await readStatus(tokens.accessToken), 401);
  assert.equal(
    (await refresh(link.clientId, tokens.refreshToken)).status,
    "invalid",
  );
});

void test("a revocation waits for a new connection and spends its code", async () => {
  const member = person("connecting", "129");
  await invite("connecting");
  const userId = await authorizedUserId(member);

  const [link, outcome] = await overlap(
    "LOCK TABLE oauth_authorization_codes IN SHARE MODE",
    () => linkTesla(userId, member.clerkUserId),
    () => revokeByMember(userId),
  );
  assert.equal(link.completed, true);
  assert.equal(outcome, "revoked");

  await invite("connecting");
  await authorizedUserId(member);
  assert.equal(await redeemCode(link.clientId, link.code), null);
});

void test("an invite without a username is listed and revokes its member", async () => {
  await invite("unnamed");
  const session = await connect(person("unnamed", "130"));
  await query(
    "UPDATE invites SET github_username = NULL WHERE accepted_by_user_id = $1",
    [session.userId],
  );
  // The member's own GitHub details can be missing too.
  await query(
    "UPDATE app_users SET github_username = NULL, github_user_id = NULL WHERE id = $1",
    [session.userId],
  );
  const pendingId = randomUUID();
  await query(
    "INSERT INTO invites (id, expires_at) VALUES ($1, NOW() + INTERVAL '1 day')",
    [pendingId],
  );

  const unnamed = (await runApp(listInvites)).filter(
    (item) => item.githubAccount === null,
  );
  assert.equal(unnamed.length, 2);
  const accepted = unnamed.find((item) => item.status === "accepted");
  assert.ok(accepted);
  const members = await runApp(listMembers(settings));
  assert.ok(members.some((member) => member.id === session.userId));

  assert.equal(await revokeByInvite(pendingId), "inactive");
  assert.equal(await readStatus(session.accessToken), 200);
  assert.equal(await revokeByInvite(accepted.id), "revoked");
  assert.equal(await readStatus(session.accessToken), 401);
});

void test("a connection without a recorded member gives no access", async () => {
  await invite("unowned");
  const session = await connect(person("unowned", "134"));
  await query("UPDATE tesla_connections SET user_id = NULL WHERE id = $1", [
    session.connectionId,
  ]);
  assert.equal(await readStatus(session.accessToken), 401);
  assert.equal(
    (await refresh(session.clientId, session.refreshToken)).status,
    "invalid",
  );
});

void test("a withdrawn invite outranks an older invite for the same person", async () => {
  const newcomer = person("two-invites", "131");
  await invite("two-invites");
  const { id } = await invite("131");
  assert.equal(await revokeByInvite(id), "inactive");
  assert.equal((await authorize(newcomer)).status, "not_invited");

  await invite("two-invites");
  assert.equal((await authorize(newcomer)).status, "authorized");
});

void test("a withdrawn invite outranks an older one for a former member", async () => {
  await invite("returns");
  const userId = await authorizedUserId(person("returns", "132"));
  await revokeByMember(userId);

  const renamed = person("returns-renamed", "132");
  await invite("132");
  const { id } = await invite("returns-renamed");
  assert.equal(await revokeByInvite(id), "inactive");
  assert.equal((await authorize(renamed)).status, "not_invited");

  await invite("132");
  assert.equal(await authorizedUserId(renamed), userId);
});

void test("withdrawing an invite during a first sign-in revokes the new member", async () => {
  const newcomer = person("signing-in", "133");
  await invite("signing-in");
  const { id } = await invite("133");

  const [signIn, outcome] = await overlap(
    "LOCK TABLE app_users IN SHARE MODE",
    () => authorize(newcomer),
    () => revokeByInvite(id),
  );
  assert.equal(signIn.status, "authorized");
  assert.equal(outcome, "revoked");
  assert.equal((await authorize(newcomer)).status, "not_invited");
});

void test("a first sign-in waits for an invite that is being withdrawn", async () => {
  await invite("waiting");
  const { id } = await invite("135");

  const [outcome, signIn] = await overlap(
    "LOCK TABLE audit_events IN SHARE MODE",
    () => revokeByInvite(id),
    () => authorize(person("waiting", "135")),
  );
  assert.equal(outcome, "inactive");
  assert.equal(signIn.status, "not_invited");
});

void test("the invite change that finishes last decides access", async () => {
  for (const [first, id] of [
    ["withdrawal", "137"],
    ["reissue", "138"],
  ] as const) {
    const username = `late-${first}`;
    const byUsername = await invite(username);
    const byId = await invite(id);
    const finished: string[] = [];
    const withdraw = async () => {
      await revokeByInvite(byId.id);
      finished.push("withdrawal");
    };
    const reissue = async () => {
      await invite(username);
      finished.push("reissue");
    };
    if (first === "withdrawal") {
      await overlap(holdInvite(byId.id), withdraw, reissue);
    } else {
      await overlap(holdInvite(byUsername.id), reissue, withdraw);
    }
    assert.equal(
      (await authorize(person(username, id))).status,
      finished.at(-1) === "reissue" ? "authorized" : "not_invited",
    );
  }
});

void test("withdrawing an invite keeps an administrator who is signing in", async () => {
  const policy = { ...settings, admins: { ids: ["139"], usernames: [] } };
  await invite("lead-before");
  const session = await connect(person("lead-before", "139"));
  const { id } = await invite("lead-after");

  const [outcome, signIn] = await overlap(
    holdInvite(id),
    () => revokeByInvite(id, policy),
    () => authorize(person("lead-after", "139"), policy),
  );
  assert.equal(outcome, "inactive");
  assert.equal(signIn.user?.role, "admin");
  assert.equal(await readStatus(session.accessToken), 200);
});

void test("an expired reissue still outranks an older invite", async () => {
  const newcomer = person("expired-reissue", "140");
  await invite("expired-reissue");
  const { id } = await invite("140");
  await revokeByInvite(id);
  await invite("140");
  await query(
    "UPDATE invites SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1",
    [id],
  );
  assert.equal((await authorize(newcomer)).status, "not_invited");

  await invite("expired-reissue");
  assert.equal((await authorize(newcomer)).status, "authorized");
});

void test("signing in accepts every open invite for the same person", async () => {
  const username = "invited-twice";
  await invite("141");
  await invite(username);
  const userId = await authorizedUserId(person(username, "141"));
  assert.equal((await inviteFor("141"))?.status, "accepted");
  assert.equal((await inviteFor(username))?.status, "accepted");
  const members = await runApp(listMembers(settings));
  assert.equal(members.filter((member) => member.id === userId).length, 1);

  // The username now belongs to another account.
  await authorizedUserId(person("invited-twice-renamed", "141"));
  const stranger = person(username, "142");
  assert.equal((await authorize(stranger)).status, "not_invited");

  assert.equal(await revokeByMember(userId), "revoked");
  assert.equal((await inviteFor("141"))?.status, "revoked");
  assert.equal((await inviteFor(username))?.status, "revoked");
});

void test("a username made of digits never stands for an account ID", async () => {
  await invite("143");
  const member = person("144", "143");
  const userId = await authorizedUserId(member);
  await invite("144");
  assert.equal(await revokeByMember(userId), "revoked");
  assert.equal((await inviteFor("144"))?.status, "pending");
  assert.equal((await authorize(member)).status, "not_invited");

  // The account with that ID joins, and changes to the member leave it alone.
  const other = await connect(person("unrelated", "144"));
  await invite("143");
  await authorizedUserId(member);
  assert.equal(await revokeByMember(userId), "revoked");
  assert.equal((await inviteFor("144"))?.status, "accepted");
  assert.equal(await readStatus(other.accessToken), 200);
});

/** Adds an active member as an earlier version stored them. */
async function addMemberWithoutGithubId(who: Person): Promise<string> {
  const userId = randomUUID();
  await query(
    "INSERT INTO app_users (id, clerk_user_id, github_username) VALUES ($1, $2, $3)",
    [userId, who.clerkUserId, who.github.username],
  );
  return userId;
}

void test("recording a member's GitHub ID accepts their username invite", async () => {
  const username = "id-recorded";
  const member = person(username, "145");
  await invite(username);
  const userId = await addMemberWithoutGithubId(member);
  assert.equal(await authorizedUserId(member), userId);
  assert.equal((await inviteFor(username))?.status, "accepted");

  assert.equal(
    await authorizedUserId(person("id-recorded-renamed", "145")),
    userId,
  );
  assert.equal(
    (await authorize(person(username, "146"))).status,
    "not_invited",
  );
});

void test("revoking a member keeps an invite that another member accepted", async () => {
  const username = "shared-name";
  await invite(username);
  const first = await connect(person(username, "147"));
  const renamed = person("shared-name-renamed", "147");
  await authorizedUserId(renamed);
  const second = person(username, "148");
  const secondId = await addMemberWithoutGithubId(second);
  await authorizedUserId(second);

  assert.equal(await revokeByMember(secondId), "revoked");
  assert.equal((await inviteFor(username))?.status, "accepted");
  assert.equal(await readStatus(first.accessToken), 200);

  // The invite stays with the first member, whatever happens to it next.
  assert.equal((await authorize(second)).status, "not_invited");
  await invite(username);
  assert.equal((await authorize(second)).status, "not_invited");
  await revokeByMember(first.userId);
  await invite(username);
  assert.equal((await authorize(second)).status, "not_invited");
  assert.equal(await authorizedUserId(renamed), first.userId);
});

type InviteChange = "save" | "expire" | "withdraw";

interface InviteStep {
  step: InviteChange;
  account: string;
}

const inviteHistories: Record<string, InviteChange[]> = {
  none: [],
  pending: ["save"],
  expired: ["save", "expire"],
  withdrawn: ["save", "withdraw"],
  reissued: ["save", "withdraw", "save"],
  lapsed: ["save", "withdraw", "save", "expire"],
};

/** Every pair of histories for an ID and a username invite, in both orders. */
function* invitePairs(firstId: number) {
  let id = firstId;
  for (const [idHistory, idSteps] of Object.entries(inviteHistories)) {
    for (const [nameHistory, nameSteps] of Object.entries(inviteHistories)) {
      for (const idFirst of [true, false]) {
        const accountId = String(id++);
        const username = `combined-${accountId}`;
        const byId = idSteps.map((step) => ({ step, account: accountId }));
        const byName = nameSteps.map((step) => ({ step, account: username }));
        yield {
          accountId,
          username,
          steps: idFirst ? [...byId, ...byName] : [...byName, ...byId],
          label: `ID ${idHistory}, username ${nameHistory}, ${idFirst ? "ID" : "username"} first`,
        };
      }
    }
  }
}

async function applySteps(steps: readonly InviteStep[]) {
  for (const { step, account } of steps) {
    if (step === "save") {
      await invite(account);
    } else if (step === "withdraw") {
      await revokeByInvite((await inviteFor(account))?.id ?? "");
    } else {
      await query(
        "UPDATE invites SET expires_at = NOW() - INTERVAL '1 second' WHERE github_username = $1",
        [account],
      );
    }
  }
}

/** An invite counts when it is open and saved after every withdrawal. */
function isInvited(steps: readonly InviteStep[]): boolean {
  const lastWithdrawal = steps.findLastIndex(({ step }) => step === "withdraw");
  return steps.some(
    ({ step, account }, index) =>
      step === "save" &&
      index > lastWithdrawal &&
      !steps
        .slice(index)
        .some((later) => later.account === account && later.step === "expire"),
  );
}

for (const [entry, firstId] of [
  ["an invite", 2_000],
  ["the allowlist", 3_000],
  ["the administrator list", 4_000],
  ["a member row without an ID, saved before the invites", 6_000],
  ["a member row without an ID, saved after the invites", 7_000],
] as const) {
  void test(`access through ${entry} stays with one person across a rename`, async () => {
    for (const pair of invitePairs(firstId)) {
      const { accountId, label, steps, username } = pair;
      const listed = { ids: [accountId], usernames: [] };
      const nobody = { ids: [], usernames: [] };
      const policy = {
        admins: entry === "the administrator list" ? listed : nobody,
        allowed: entry === "the allowlist" ? listed : nobody,
      };
      const isWithdrawn = (account: string) =>
        steps.some(
          (step) => step.step === "withdraw" && step.account === account,
        );
      // Before the ID is recorded, only the username leads to the member row.
      const isExpected =
        isInvited(steps) ||
        entry === "the administrator list" ||
        entry.endsWith("after the invites") ||
        (entry === "the allowlist" &&
          !isWithdrawn(accountId) &&
          !isWithdrawn(username)) ||
        (entry.endsWith("before the invites") && !isWithdrawn(username));
      const member = person(username, accountId);
      if (entry.endsWith("before the invites")) {
        await addMemberWithoutGithubId(member);
      }
      await applySteps(steps);
      if (entry.endsWith("after the invites")) {
        await addMemberWithoutGithubId(member);
      }
      const signIn = await authorize(member, policy);
      assert.equal(signIn.status === "authorized", isExpected, label);
      if (!signIn.user) {
        continue;
      }

      const hasUsernameInvite =
        (await inviteFor(username))?.status === "accepted";
      const renamed = person(`${username}-renamed`, accountId);
      const stranger = person(username, `9${accountId}`);
      const assertAccess = async (expected: boolean) => {
        const access = await authorize(renamed, { ...policy, admins: nobody });
        assert.equal(access.status === "authorized", expected, label);
        const other = await authorize(stranger, policy);
        assert.equal(other.status, "not_invited", label);
      };
      await assertAccess(true);
      assert.equal(await revokeByMember(signIn.user.id), "revoked", label);
      await assertAccess(false);
      await invite(accountId);
      await assertAccess(true);
      await revokeByMember(signIn.user.id);
      await assertAccess(false);
      if (hasUsernameInvite) {
        await invite(username);
        await assertAccess(true);
      }
    }
  });
}

void test("before a first sign-in, a username invite follows the username", async () => {
  for (const { accountId, label, steps, username } of invitePairs(5_000)) {
    await applySteps(steps);
    for (const [who, account] of [
      [person(`${username}-renamed`, accountId), accountId],
      [person(username, `9${accountId}`), username],
    ] as const) {
      const signIn = await authorize(who);
      assert.equal(
        signIn.status === "authorized",
        isInvited(steps.filter((step) => step.account === account)),
        label,
      );
    }
  }
});
