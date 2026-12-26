import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect, Redacted } from "effect";

import { POST as disconnectRoute } from "@/app/connections/[connectionId]/disconnect/route";
import { POST as mcp } from "@/app/mcp/route";
import { POST as register } from "@/app/oauth/register/route";
import { hashToken } from "@/lib/crypto";
import { removeExpiredRecords } from "@/lib/db/cleanup";
import { listConnections, startTeslaSignIn } from "@/lib/db/connections";
import { revokeMember } from "@/lib/db/store";
import { runApp } from "@/lib/runtime";

import { signInAs } from "./support/clerk";
import {
  appUrl,
  connect,
  epoch,
  formPost,
  invite,
  linkTesla,
  mcpRequest,
  person,
  query,
  readStatus,
  redeemCode,
  redirectUri,
  refresh,
  registerClient,
  settings,
  setupDrive,
  tesla,
  toolCall,
  toolResultSchema,
} from "./support/drive";

setupDrive();

async function invited(username: string, id: string) {
  await invite(username);
  return person(username, id);
}

async function callTool(accessToken: string) {
  const response = await mcp(mcpRequest(accessToken, toolCall()));
  assert.equal(response.status, 200);
  return toolResultSchema.parse(await response.json()).result;
}

async function connectionRow(connectionId: string) {
  const [row] = await query("SELECT * FROM tesla_connections WHERE id = $1", [
    connectionId,
  ]);
  return row ?? assert.fail("The connection row is missing.");
}

function disconnectRequest(
  connectionId: string,
  headers?: Record<string, string>,
) {
  return disconnectRoute(
    formPost(`/connections/${connectionId}/disconnect`, {}, headers),
    { params: Promise.resolve({ connectionId }) },
  );
}

async function assertCredentialsDeleted(connectionId: string) {
  const row = await connectionRow(connectionId);
  assert.equal(row.access_token_encrypted, null);
  assert.equal(row.refresh_token_encrypted, null);
}

void test("a session row that was changed in the database is refused", async () => {
  const mine = await connect(await invited("signed", "501"));
  const other = await connect(await invited("signed-other", "502"));
  const changes: [string, unknown[]][] = [
    ["connection_id = $2", [other.connectionId]],
    ["client_id = $2", [other.clientId]],
    ["scopes = $2", ["tesla.read extra"]],
    ["family_id = $2", [randomUUID()]],
    ["expires_at = expires_at + INTERVAL '1 day'", []],
    ["session_expires_at = session_expires_at + INTERVAL '1 day'", []],
    ["signature = NULL", []],
  ];
  for (const table of ["oauth_access_tokens", "oauth_refresh_tokens"]) {
    const token =
      table === "oauth_access_tokens" ? mine.accessToken : mine.refreshToken;
    const hash = hashToken(token);
    for (const [change, values] of changes) {
      const [original] = await query(
        `SELECT * FROM ${table} WHERE token_hash = $1`,
        [hash],
      );
      await query(`UPDATE ${table} SET ${change} WHERE token_hash = $1`, [
        hash,
        ...values,
      ]);
      if (table === "oauth_access_tokens") {
        assert.equal(await readStatus(token), 401, change);
      } else {
        assert.equal(
          (await refresh(mine.clientId, token)).status,
          "invalid",
          change,
        );
      }
      await query(
        `UPDATE ${table}
        SET connection_id = $2, client_id = $3, scopes = $4, family_id = $5,
          expires_at = $6, session_expires_at = $7, signature = $8
        WHERE token_hash = $1`,
        [
          hash,
          original?.connection_id,
          original?.client_id,
          original?.scopes,
          original?.family_id,
          original?.expires_at,
          original?.session_expires_at,
          original?.signature,
        ],
      );
    }
  }
  assert.equal(await readStatus(mine.accessToken), 200);
  assert.equal(
    (await refresh(mine.clientId, mine.refreshToken)).status,
    "issued",
  );
});

void test("a session row added without the key is refused", async () => {
  const session = await connect(await invited("added", "503"));
  await query(
    `INSERT INTO oauth_access_tokens (
      token_hash, client_id, connection_id, resource, scopes, family_id,
      expires_at, session_expires_at, signature
    )
    SELECT $2, client_id, connection_id, resource, scopes, family_id,
      expires_at, session_expires_at, signature
    FROM oauth_access_tokens WHERE token_hash = $1`,
    [hashToken(session.accessToken), hashToken("another-token")],
  );
  assert.equal(await readStatus("another-token"), 401);
});

void test("Tesla credentials work only on their own connection", async () => {
  const mine = await connect(await invited("sealed", "504"));
  const other = await connect(await invited("sealed-other", "505"));
  await query(
    `UPDATE tesla_connections mine
    SET access_token_encrypted = other.access_token_encrypted
    FROM tesla_connections other
    WHERE mine.id = $1 AND other.id = $2`,
    [mine.connectionId, other.connectionId],
  );
  tesla.requests.length = 0;
  assert.equal((await callTool(mine.accessToken)).isError, true);
  assert.equal(tesla.requests.length, 0);
  assert.equal((await callTool(other.accessToken)).isError, undefined);
});

void test("using an authorization code again ends its sessions", async () => {
  const session = await connect(await invited("code-twice", "506"));
  const renewed = await refresh(session.clientId, session.refreshToken);
  // Only the client that the code belongs to can use it again.
  assert.equal(
    (await redeemCode(await registerClient(), session.code)).status,
    "invalid",
  );
  assert.equal(await readStatus(renewed.accessToken), 200);
  assert.equal(
    (await redeemCode(session.clientId, session.code)).status,
    "replayed",
  );
  for (const token of [session.accessToken, renewed.accessToken]) {
    assert.equal(await readStatus(token), 401);
  }
  assert.equal(
    (await refresh(session.clientId, renewed.refreshToken)).status,
    "invalid",
  );
});

void test("using a refresh token again ends its sessions", async () => {
  const session = await connect(await invited("refresh-twice", "507"));
  const renewed = await refresh(session.clientId, session.refreshToken);
  assert.equal(
    (await refresh(session.clientId, session.refreshToken)).status,
    "replayed",
  );
  assert.equal(await readStatus(renewed.accessToken), 401);
});

void test("reuse during a renewal also ends the renewed session", async () => {
  const session = await connect(await invited("overlap", "521"));
  const second = await refresh(session.clientId, session.refreshToken);

  // Another connection holds the current token's row until both requests wait.
  const outside = PgClient.layer({
    url: Redacted.make(process.env.DATABASE_URL ?? ""),
  });
  const overlap = Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const waitForBlocked = (count: number) =>
      Effect.gen(function* () {
        let blocked: readonly unknown[] = [];
        while (blocked.length < count) {
          yield* Effect.sleep("20 millis");
          blocked = yield* sql`
            SELECT DISTINCT waiting.pid
            FROM pg_locks waiting
            INNER JOIN pg_locks held ON held.pid = waiting.pid
            INNER JOIN pg_database d ON d.oid = held.database
            WHERE NOT waiting.granted AND d.datname = CURRENT_DATABASE()
          `;
        }
      });
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          SELECT 1 FROM oauth_refresh_tokens
          WHERE token_hash = ${hashToken(second.refreshToken)} FOR UPDATE
        `;
        const renewal = refresh(session.clientId, second.refreshToken);
        yield* waitForBlocked(1);
        const reuse = refresh(session.clientId, session.refreshToken);
        yield* waitForBlocked(2);
        return { renewal, reuse };
      }),
    );
  });
  const { renewal, reuse } = await Effect.runPromise(
    overlap.pipe(Effect.provide(outside)),
  );
  const third = await renewal;
  assert.equal(third.status, "issued");
  assert.equal((await reuse).status, "replayed");
  assert.equal(await readStatus(third.accessToken), 401);
  assert.equal(
    (await refresh(session.clientId, third.refreshToken)).status,
    "invalid",
  );
});

void test("connecting again replaces the same app's connection only", async () => {
  const who = await invited("reconnects", "508");
  const sharedCallback =
    "https://chatgpt.com/connector_platform_oauth_redirect";
  const connector = await connect(who);
  const separate = await connect(who, { clientRedirectUri: sharedCallback });
  const alsoSeparate = await connect(who, {
    clientRedirectUri: sharedCallback,
  });

  // Until the new code is exchanged, the earlier connection keeps working.
  const link = await linkTesla(who);
  assert.equal(await readStatus(connector.accessToken), 200);
  assert.equal((await redeemCode(link.clientId, link.code)).status, "issued");
  assert.equal(await readStatus(connector.accessToken), 401);
  await assertCredentialsDeleted(connector.connectionId);

  await connect(who, {
    clientId: separate.clientId,
    clientRedirectUri: sharedCallback,
  });
  assert.equal(await readStatus(separate.accessToken), 401);
  assert.equal(await readStatus(alsoSeparate.accessToken), 200);
});

void test("a person can disconnect only their own apps", async () => {
  const who = await invited("disconnects", "509");
  const stranger = await invited("stranger", "510");
  const session = await connect(who);
  await connect(stranger);
  const disconnect = async (headers?: Record<string, string>) => {
    const response = await disconnectRequest(session.connectionId, headers);
    return response.status === 303
      ? new URL(response.headers.get("location") ?? "").searchParams.get(
          "result",
        )
      : response.status;
  };

  signInAs(stranger);
  assert.equal(await disconnect(), "not_found");
  signInAs(who);
  assert.equal(await disconnect({ origin: "https://other.example.test" }), 403);
  assert.equal(await readStatus(session.accessToken), 200);
  assert.deepEqual(
    (await runApp(listConnections(who.clerkUserId))).map(({ id }) => id),
    [session.connectionId],
  );

  assert.equal(await disconnect(), "disconnected");
  assert.equal(await readStatus(session.accessToken), 401);
  await assertCredentialsDeleted(session.connectionId);
  assert.deepEqual(await runApp(listConnections(who.clerkUserId)), []);
  assert.equal(await disconnect(), "not_found");
});

void test("revoking a member deletes their Tesla credentials", async () => {
  const session = await connect(await invited("leaves", "511"));
  await runApp(revokeMember(session.userId, "user_admin", settings));
  await assertCredentialsDeleted(session.connectionId);

  // Undoing the visible changes does not bring the session back.
  await query("UPDATE app_users SET status = 'active' WHERE id = $1", [
    session.userId,
  ]);
  await query("UPDATE oauth_access_tokens SET revoked_at = NULL");
  await query(
    "UPDATE tesla_connections SET disconnected_at = NULL WHERE id = $1",
    [session.connectionId],
  );
  assert.equal(await readStatus(session.accessToken), 401);
});

void test("renewing tokens never extends the connection's end date", async () => {
  const who = await invited("lifetime", "512");
  const sessionExpiresAtEpoch = epoch() + 2;
  const session = await connect(who, { sessionExpiresAtEpoch });
  const renewed = await refresh(session.clientId, session.refreshToken);
  assert.equal(renewed.status, "issued");
  assert.equal(await readStatus(renewed.accessToken), 200);
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(await readStatus(renewed.accessToken), 401);
  assert.equal(
    (await refresh(session.clientId, renewed.refreshToken)).status,
    "invalid",
  );
});

void test("vehicle requests are limited per member", async () => {
  const busy = await connect(await invited("busy", "513"));
  const quiet = await connect(await invited("quiet", "514"));
  // Start in a fresh minute, so that all requests share one window.
  const secondsLeft = 60 - (epoch() % 60);
  if (secondsLeft < 5) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeft * 1_000));
  }
  const results = [];
  for (let count = 0; count < 31; count += 1) {
    results.push(await callTool(busy.accessToken));
  }
  assert.equal(results.filter(({ isError }) => isError).length, 1);
  assert.match(
    results.at(-1)?.content[0]?.text ?? "",
    /Too many vehicle requests/,
  );
  assert.equal((await callTool(quiet.accessToken)).isError, undefined);
});

void test("client registrations are limited per address", async () => {
  const attempt = (address: string) =>
    register(
      new Request(`${appUrl}/oauth/register`, {
        method: "POST",
        headers: { "x-forwarded-for": address },
        body: JSON.stringify({ redirect_uris: [redirectUri] }),
      }),
    );
  const statuses = [];
  for (let count = 0; count < 11; count += 1) {
    statuses.push((await attempt("192.0.2.1")).status);
  }
  assert.deepEqual(statuses, [...Array<number>(10).fill(201), 429]);
  assert.equal((await attempt("192.0.2.2")).status, 201);
  const buckets = await query("SELECT bucket FROM rate_limits");
  assert.equal(JSON.stringify(buckets).includes("192.0.2"), false);
});

void test("cleanup keeps what replay detection needs", async () => {
  const who = await invited("cleaned", "515");
  const session = await connect(who);
  const renewed = await refresh(session.clientId, session.refreshToken);
  const abandoned = await linkTesla(await invited("abandoned", "516"));
  const ended = await connect(await invited("ended", "517"));
  const oldClient = await registerClient();
  const newClient = await registerClient();
  const signingInClient = await registerClient();
  await runApp(
    startTeslaSignIn("pending", session.userId, signingInClient, epoch() + 600),
  );
  const [earlier] = await query(
    `INSERT INTO tesla_connections (
      id, user_id, access_token_encrypted, refresh_token_encrypted, scopes, expires_at
    ) VALUES ('earlier', $1, 'v1', 'v1', 'openid', NOW()) RETURNING id`,
    [session.userId],
  );
  assert.ok(earlier);

  await query(
    "UPDATE oauth_access_tokens SET expires_at = NOW() - INTERVAL '2 days' WHERE token_hash = $1",
    [hashToken(session.accessToken)],
  );
  await query(
    "UPDATE oauth_authorization_codes SET expires_at = NOW() - INTERVAL '2 days'",
  );
  await query(
    "UPDATE oauth_refresh_tokens SET session_expires_at = NOW() - INTERVAL '2 days', expires_at = NOW() - INTERVAL '2 days' WHERE connection_id = $1",
    [ended.connectionId],
  );
  await query(
    "UPDATE tesla_connections SET updated_at = NOW() - INTERVAL '2 hours'",
  );
  await query(
    "UPDATE oauth_clients SET created_at = NOW() - INTERVAL '31 days' WHERE client_id <> $1",
    [newClient],
  );
  const cleanUp = async () => {
    await query("DELETE FROM rate_limits WHERE bucket = 'cleanup'");
    await runApp(removeExpiredRecords);
  };
  await cleanUp();

  // Connections from before version 2 stay for a week after the first new one.
  assert.equal((await connectionRow("earlier")).refresh_token_encrypted, "v1");
  await query(
    "UPDATE tesla_connections SET created_at = NOW() - INTERVAL '8 days' WHERE id = $1",
    [session.connectionId],
  );
  await cleanUp();
  await assertCredentialsDeleted("earlier");
  await assertCredentialsDeleted(abandoned.connectionId);
  await assertCredentialsDeleted(ended.connectionId);
  assert.notEqual(
    (await connectionRow(session.connectionId)).refresh_token_encrypted,
    null,
  );
  assert.equal(await readStatus(renewed.accessToken), 200);
  const clients = (await query("SELECT client_id FROM oauth_clients")).map(
    (row) => row.client_id,
  );
  assert.equal(clients.includes(oldClient), false);
  assert.equal(clients.includes(newClient), true);
  assert.equal(clients.includes(signingInClient), true);
  assert.equal(clients.includes(session.clientId), true);
  assert.equal(
    (
      await query("SELECT 1 FROM oauth_access_tokens WHERE token_hash = $1", [
        hashToken(session.accessToken),
      ])
    ).length,
    0,
  );
  // The used refresh token is still known, so using it again is noticed.
  assert.equal(
    (await refresh(session.clientId, session.refreshToken)).status,
    "replayed",
  );
});

void test("an abandoned token refresh is taken over", async () => {
  const session = await connect(await invited("lease", "518"), {
    teslaExpiresAtEpoch: epoch() - 60,
  });
  await query(
    "UPDATE tesla_connections SET refresh_lease_id = 'gone', refresh_lease_expires_at = NOW() + INTERVAL '1 second' WHERE id = $1",
    [session.connectionId],
  );
  assert.equal((await callTool(session.accessToken)).isError, undefined);
  const row = await connectionRow(session.connectionId);
  assert.equal(Number(row.token_version), 2);
  assert.equal(row.refresh_lease_id, null);
});

void test("disconnecting during a token refresh wins", async () => {
  const who = await invited("mid-refresh", "519");
  const session = await connect(who, { teslaExpiresAtEpoch: epoch() - 60 });
  signInAs(who);
  tesla.requests.length = 0;
  tesla.tokenDelayMs = 1_000;
  const call = callTool(session.accessToken);
  while (!tesla.requests.some(({ path }) => path === "/token")) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal((await disconnectRequest(session.connectionId)).status, 303);
  await assertCredentialsDeleted(session.connectionId);
  assert.equal(
    Number((await connectionRow(session.connectionId)).token_version),
    2,
  );
  const result = await call;
  tesla.tokenDelayMs = 0;
  assert.equal(result.isError, true);
  await assertCredentialsDeleted(session.connectionId);
});

void test("audit events name the member and client and cannot change", async () => {
  const session = await connect(await invited("audited", "520"));
  const [event] = await query(
    "SELECT user_id, client_id FROM audit_events WHERE connection_id = $1",
    [session.connectionId],
  );
  assert.deepEqual(event, {
    user_id: session.userId,
    client_id: session.clientId,
  });
  for (const statement of [
    "UPDATE audit_events SET details = '{}'",
    "DELETE FROM audit_events",
    "TRUNCATE audit_events",
  ]) {
    await assert.rejects(query(statement));
  }
});
