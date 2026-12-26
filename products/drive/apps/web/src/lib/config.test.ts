import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";

import { ConfigProvider, Effect } from "effect";

import { AppConfigLive, AppConfigService, reveal } from "./config";
import { KeyRing } from "./crypto";

const baseEnv = {
  APP_URL: "https://drive.example.test",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64url"),
  TESLA_CLIENT_ID: "synthetic-client",
  TESLA_CLIENT_SECRET: "synthetic-secret",
  TESLA_REDIRECT_URI: "https://drive.example.test/auth/tesla/callback",
  BENT_DRIVE_ADMIN_GITHUB_USERS: "admin",
  BENT_DRIVE_ALLOWED_GITHUB_USERS: "member",
};

function loadConfig(env: Record<string, string>) {
  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* AppConfigService;
    }).pipe(
      Effect.provide(AppConfigLive),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({ env: { ...baseEnv, ...env } }),
      ),
    ),
  );
}

void test("requires verified TLS for ssl=true and ssl=1 database URLs", async () => {
  for (const flag of ["true", "1"]) {
    const config = await loadConfig({
      DATABASE_URL: `postgres://user@db.example.test/drive?ssl=${flag}`,
    });
    assert.equal(
      new URL(reveal(config.databaseUrl)).searchParams.get("sslmode"),
      "verify-full",
    );
  }
});

void test("requires verified TLS for every database on another machine", async () => {
  for (const url of [
    "postgres://user@db.example.test/drive",
    "postgres://user@db.example.test/drive?sslmode=disable",
    "postgres://user@db.example.test/drive?sslmode=require&ssl=false",
    "postgres://user@localhost/drive?host=db.example.test&sslmode=disable",
  ]) {
    const config = await loadConfig({ DATABASE_URL: url });
    assert.deepEqual(
      new URL(reveal(config.databaseUrl)).searchParams.getAll("sslmode"),
      ["verify-full"],
    );
  }
});

void test("requests only read-only Tesla permissions", async () => {
  const DATABASE_URL = "postgres://user@localhost/drive";
  const config = await loadConfig({
    DATABASE_URL,
    TESLA_SCOPES: "openid vehicle_device_data vehicle_cmds",
  });
  assert.equal(config.teslaScopes, "openid vehicle_device_data");
  assert.equal(
    (await loadConfig({ DATABASE_URL })).teslaScopes,
    "openid offline_access vehicle_device_data",
  );
});

void test("climate changes need complete settings", async () => {
  const DATABASE_URL = "postgres://user@localhost/drive";
  assert.equal((await loadConfig({ DATABASE_URL })).climateSigner, null);
  const CLIMATE_SIGNER_URL = "https://signer.example.test";
  assert.equal(
    (await loadConfig({ DATABASE_URL, CLIMATE_SIGNER_URL })).climateSigner,
    null,
  );
  const config = await loadConfig({
    DATABASE_URL,
    CLIMATE_SIGNER_URL,
    CLIMATE_SIGNER_SIGNING_KEY: generateKeyPairSync("ed25519")
      .privateKey.export({ format: "der", type: "pkcs8" })
      .toString("base64"),
  });
  assert.equal(config.climateSigner?.origin, CLIMATE_SIGNER_URL);
  assert.equal(config.teslaScopes, "openid offline_access vehicle_device_data");
});

void test("reads GitHub account IDs and usernames", async () => {
  const config = await loadConfig({
    DATABASE_URL: "postgres://user@localhost/drive",
    BENT_DRIVE_ADMIN_GITHUB_USERS: " @Admin , 101",
  });
  assert.deepEqual(config.accessPolicy, {
    admins: { ids: ["101"], usernames: ["admin"] },
    allowed: { ids: [], usernames: ["member"] },
  });
});

void test("keeps the sslmode of a local database", async () => {
  const config = await loadConfig({
    DATABASE_URL: "postgres://user@localhost/drive?sslmode=disable&ssl=true",
  });
  assert.equal(
    new URL(reveal(config.databaseUrl)).searchParams.get("sslmode"),
    "disable",
  );
});

void test("reads token lifetimes with surrounding whitespace", async () => {
  const config = await loadConfig({
    DATABASE_URL: "postgres://user@localhost/drive",
    MCP_ACCESS_TOKEN_TTL_SECONDS: "1800\n",
    MCP_REFRESH_TOKEN_TTL_DAYS: " 30 ",
  });
  assert.equal(config.mcpAccessTokenTtlSeconds, 1800);
  assert.equal(config.mcpRefreshTokenTtlSeconds, 30 * 24 * 60 * 60);
});

void test("uses default token lifetimes when unset", async () => {
  const config = await loadConfig({
    DATABASE_URL: "postgres://user@localhost/drive",
  });
  assert.equal(config.mcpAccessTokenTtlSeconds, 3_600);
  assert.equal(config.mcpRefreshTokenTtlSeconds, 90 * 24 * 60 * 60);
});

void test("reads previous encryption keys and the session lifetime", async () => {
  const previousKey = Buffer.alloc(32, 2).toString("base64url");
  const sealed = new KeyRing(previousKey).seal("consent-ticket", [], "value");
  const DATABASE_URL = "postgres://user@localhost/drive";
  const config = await loadConfig({
    DATABASE_URL,
    MCP_SESSION_TTL_DAYS: "7",
    TOKEN_ENCRYPTION_PREVIOUS_KEYS: ` ${previousKey} ,\n`,
  });
  assert.equal(config.keys.open("consent-ticket", [], sealed), "value");
  assert.equal(config.mcpSessionTtlSeconds, 7 * 24 * 60 * 60);
  const defaults = await loadConfig({ DATABASE_URL });
  assert.throws(() => defaults.keys.open("consent-ticket", [], sealed));
  assert.equal(defaults.mcpSessionTtlSeconds, 90 * 24 * 60 * 60);
});
