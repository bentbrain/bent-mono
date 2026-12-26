import assert from "node:assert/strict";
import test from "node:test";

import { POST as revokeInviteRoute } from "@/app/admin/invites/[inviteId]/revoke/route";
import { POST as createInviteRoute } from "@/app/admin/invites/create/route";
import { POST as revokeMemberRoute } from "@/app/admin/members/[memberId]/revoke/route";

import { signInAs } from "./support/clerk";
import {
  authorizedUserId,
  connect,
  formPost,
  invite,
  person,
  query,
  setupDrive,
} from "./support/drive";

setupDrive();

const owner = person("owner", "301");

const resultOf = (response: Response) =>
  new URL(response.headers.get("location") ?? "missing:").searchParams.get(
    "result",
  );
const create = (
  fields: Record<string, string>,
  headers?: Record<string, string>,
) => createInviteRoute(formPost("/admin/invites/create", fields, headers));
const revokeMemberById = (memberId: string, headers?: Record<string, string>) =>
  revokeMemberRoute(
    formPost(`/admin/members/${memberId}/revoke`, {}, headers),
    { params: Promise.resolve({ memberId }) },
  );
const revokeInviteById = (inviteId: string) =>
  revokeInviteRoute(formPost(`/admin/invites/${inviteId}/revoke`, {}), {
    params: Promise.resolve({ inviteId }),
  });

void test("administrators invite and revoke, and see what happened", async () => {
  signInAs(owner);
  const invited = await create({ githubAccount: "Guest", expiresInDays: "14" });
  assert.equal(invited.status, 303);
  assert.equal(resultOf(invited), "invited");

  const userId = await authorizedUserId(person("guest", "302"));
  assert.equal(
    resultOf(await create({ githubAccount: "guest", expiresInDays: "30" })),
    "already_member",
  );
  assert.equal(resultOf(await revokeMemberById(userId)), "revoked");
  assert.equal(resultOf(await revokeMemberById(userId)), "inactive");

  const { id } = await invite("nobody-yet");
  assert.equal(resultOf(await revokeInviteById(id)), "inactive");
});

void test("the signed-in administrator cannot be revoked", async () => {
  signInAs(owner);
  await create({ githubAccount: "303", expiresInDays: "1" });
  const [row] = await query(
    "SELECT id FROM app_users WHERE github_user_id = '301'",
  );
  assert.equal(resultOf(await revokeMemberById(String(row?.id))), "protected");
});

void test("an administrator's first request binds their account ID", async () => {
  signInAs(owner);
  await create({ githubAccount: "304", expiresInDays: "1" });
  signInAs(person("owner", "305"));
  assert.equal(
    (await create({ githubAccount: "306", expiresInDays: "1" })).status,
    403,
  );
});

void test("members and other sites cannot use the administrator routes", async () => {
  await invite("ordinary");
  const member = person("ordinary", "307");
  const session = await connect(member);
  signInAs(member);
  assert.equal((await revokeMemberById(session.userId)).status, 403);

  signInAs(owner);
  const foreign: Record<string, string>[] = [
    { origin: "https://other.example.test" },
    { "sec-fetch-site": "same-site" },
  ];
  for (const headers of foreign) {
    assert.equal((await revokeMemberById(session.userId, headers)).status, 403);
    assert.equal(
      (await create({ githubAccount: "308", expiresInDays: "1" }, headers))
        .status,
      403,
    );
  }
});

void test("invite forms are validated and limited in size", async () => {
  signInAs(owner);
  assert.equal(
    (await create({ githubAccount: "not--a-user", expiresInDays: "1" })).status,
    400,
  );
  assert.equal(
    (await create({ githubAccount: "a".repeat(5_000), expiresInDays: "1" }))
      .status,
    413,
  );
});
