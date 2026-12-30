import assert from "node:assert/strict";
import test from "node:test";

import { GET as health } from "@/app/api/health/route";
import { POST as mcp } from "@/app/mcp/route";
import { migrate } from "@/lib/db/migrate";
import { readSchemaVersion } from "@/lib/db/schema-version";
import { runApp } from "@/lib/runtime";

import {
  appUrl,
  authorizedUserId,
  invite,
  mcpRequest,
  person,
  query,
  readStatus,
  setupDrive,
  toolCall,
} from "./support/drive";

setupDrive({ schemaVersion: 1 });

const getHealth = () => health(new Request(`${appUrl}/api/health`));

void test("the service waits for the migration and then starts", async () => {
  const [user, client] = [
    "11111111-1111-4111-8111-111111111111",
    "client_before",
  ];
  await query(
    "INSERT INTO app_users (id, clerk_user_id, github_username, github_user_id) VALUES ($1, 'user_601', 'before', '601')",
    [user],
  );
  await query(
    "INSERT INTO oauth_clients (client_id, redirect_uris) VALUES ($1, '[]')",
    [client],
  );
  await query(
    "INSERT INTO tesla_connections (id, user_id, access_token_encrypted, refresh_token_encrypted, scopes, expires_at) VALUES ('before', $1, 'a.b.c', 'a.b.c', 'vehicle_device_data', NOW() + INTERVAL '1 day')",
    [user],
  );
  await query(
    "INSERT INTO oauth_access_tokens (token_hash, client_id, connection_id, resource, scopes, family_id, expires_at) VALUES (ENCODE(SHA256('before'), 'hex'), $1, 'before', $2, 'tesla.read', 'family', NOW() + INTERVAL '1 day')",
    [client, `${appUrl}/mcp`],
  );

  const behind = await getHealth();
  assert.equal(behind.status, 503);
  assert.deepEqual(await behind.json(), {
    name: "bent-drive-copilot",
    status: "schema_behind",
    mode: "read-only",
    database: "connected",
    schemaVersion: 1,
    requiredSchemaVersion: 2,
  });
  assert.equal((await mcp(mcpRequest("before", toolCall()))).status, 500);
  await assert.rejects(invite("too-early"));

  await runApp(migrate);
  await runApp(migrate);
  assert.equal(await runApp(readSchemaVersion), 2);
  assert.equal((await getHealth()).status, 200);

  // Members stay. Sessions from before the migration have to reconnect.
  assert.equal(await authorizedUserId(person("before", "601")), user);
  assert.equal(await readStatus("before"), 401);
});
