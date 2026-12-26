import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";

import { runApp } from "@/lib/runtime";

import {
  connect,
  invite,
  person,
  query,
  registerClient,
  setupDrive,
} from "./support/drive";

setupDrive();

/** Runs the SQL from the README's rollback steps, as written there. */
async function runRollbackSql() {
  const readme = await readFile("README.md", "utf8");
  const [block, ...others] = [...readme.matchAll(/```sql\n([\s\S]*?)```/g)];
  assert.ok(block?.[1]);
  assert.equal(others.length, 0);
  const statements = block[1]
    .replaceAll(/^\s*--.*$/gm, "")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  assert.equal(statements.at(0), "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  await runApp(
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      yield* sql.withTransaction(
        Effect.forEach(
          statements.slice(1, -1),
          (statement) => sql.unsafe(statement),
          { discard: true },
        ),
      );
    }),
  );
}

/** Adds a connection as the previous version stores it. */
async function connectOnPreviousVersion(userId: string, daysAgo: number) {
  const connectionId = randomUUID();
  const clientId = await registerClient();
  await query(
    `INSERT INTO tesla_connections (
      id, user_id, access_token_encrypted, refresh_token_encrypted, scopes,
      expires_at, created_at
    ) VALUES ($1, $2, 'v1', 'v1', 'openid', NOW(), NOW() - MAKE_INTERVAL(days => $3))`,
    [connectionId, userId, daysAgo],
  );
  await query(
    `INSERT INTO oauth_authorization_codes (
      code_hash, client_id, connection_id, redirect_uri, resource, scopes,
      code_challenge, expires_at
    ) VALUES ($1, $2, $3, '', '', '', '', NOW() + INTERVAL '1 day')`,
    [randomUUID(), clientId, connectionId],
  );
  for (const table of ["oauth_access_tokens", "oauth_refresh_tokens"]) {
    await query(
      `INSERT INTO ${table} (
        token_hash, client_id, connection_id, resource, scopes, family_id, expires_at
      ) VALUES ($1, $2, $3, '', '', '', NOW() + INTERVAL '60 days')`,
      [randomUUID(), clientId, connectionId],
    );
  }
  return connectionId;
}

/** How many unused codes and unrevoked tokens a connection has. */
async function openRecords(connectionId: string) {
  const [row] = await query(
    `SELECT
      (SELECT COUNT(*) FROM oauth_authorization_codes
        WHERE connection_id = $1 AND used_at IS NULL)
      + (SELECT COUNT(*) FROM oauth_access_tokens
        WHERE connection_id = $1 AND revoked_at IS NULL)
      + (SELECT COUNT(*) FROM oauth_refresh_tokens
        WHERE connection_id = $1 AND revoked_at IS NULL) AS open`,
    [connectionId],
  );
  return Number(row?.open);
}

void test("a rollback restores earlier connections for one week only", async () => {
  await invite("rolls-back");
  const current = await connect(person("rolls-back", "701"));
  const earlier = await connectOnPreviousVersion(current.userId, 30);
  const setCurrentAge = (daysAgo: number) =>
    query(
      "UPDATE tesla_connections SET created_at = NOW() - MAKE_INTERVAL(days => $2) WHERE id = $1",
      [current.connectionId, daysAgo],
    );

  await setCurrentAge(6);
  await runRollbackSql();
  assert.equal(await openRecords(current.connectionId), 0);
  assert.equal(await openRecords(earlier), 3);

  // Nothing else has to happen in between for the week to end.
  await setCurrentAge(14);
  await runRollbackSql();
  assert.equal(await openRecords(earlier), 0);

  const later = await connectOnPreviousVersion(current.userId, 0);
  await runRollbackSql();
  assert.equal(await openRecords(later), 3);
  await query(
    "UPDATE tesla_connections SET created_at = NOW() - INTERVAL '8 days' WHERE id = $1",
    [later],
  );
  await runRollbackSql();
  assert.equal(await openRecords(later), 3);
});
