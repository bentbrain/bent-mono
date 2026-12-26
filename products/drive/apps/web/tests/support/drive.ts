import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, before } from "node:test";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect, Redacted } from "effect";
import { z } from "zod";

import { POST as mcp } from "@/app/mcp/route";
import type { AccessPolicy } from "@/lib/access";
import { AppConfigService } from "@/lib/config";
import { hashToken } from "@/lib/crypto";
import { completeTeslaAuthorization } from "@/lib/db/connections";
import { migrate } from "@/lib/db/migrate";
import {
  exchangeAuthorizationCodeForTokens,
  rotateRefreshToken,
} from "@/lib/db/sessions";
import {
  authorizeGithubIdentity,
  createInvite,
  registerOAuthClient,
} from "@/lib/db/store";
import { AppRuntime, runApp } from "@/lib/runtime";

import type { AddressInfo } from "node:net";

export const appUrl = "https://drive.example.test";
export const mcpResource = `${appUrl}/mcp`;
export const redirectUri = "https://chatgpt.com/connector/oauth/example";
export const vin = "TESTV1N0000000001";
const encryptionKey = Buffer.alloc(32, 7).toString("base64url");

/** A local stand-in for Tesla's token service and Fleet API. */
export const tesla: {
  requests: { path: string; authorization: string | undefined }[];
  vehicleName: string;
  chargingState: string;
  stallTokenRequests: boolean;
  tokenDelayMs: number;
  /** The permissions Tesla says it granted. */
  grantedScopes: string | undefined;
} = {
  requests: [],
  vehicleName: "Nova",
  chargingState: "Charging",
  stallTokenRequests: false,
  tokenDelayMs: 0,
  grantedScopes: undefined,
};

const teslaServer = createServer((request, response) => {
  const path = request.url ?? "/";
  tesla.requests.push({ path, authorization: request.headers.authorization });
  request.resume();
  const send = (body: unknown) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const vehicle = { vin, display_name: tesla.vehicleName, state: "online" };
  if (path === "/token") {
    if (!tesla.stallTokenRequests) {
      setTimeout(() => {
        send({
          access_token: `tesla-access-${randomUUID()}`,
          refresh_token: `tesla-refresh-${randomUUID()}`,
          expires_in: 28_800,
          scope: tesla.grantedScopes,
        });
      }, tesla.tokenDelayMs);
    }
  } else if (path === "/api/1/vehicles") {
    send({ response: [vehicle] });
  } else {
    send({
      response: {
        ...vehicle,
        charge_state: { charging_state: tesla.chargingState },
      },
    });
  }
});

/**
 * Gives a test file its own Drive database and stand-in Tesla services, and
 * removes them afterwards.
 */
export function setupDrive({
  schemaVersion = 2,
}: { schemaVersion?: 1 | 2 } = {}): void {
  const database = `drive_test_${randomUUID().replaceAll("-", "")}`;
  before(() => startDrive(database, schemaVersion));
  after(async () => {
    teslaServer.closeAllConnections();
    teslaServer.close();
    await AppRuntime.dispose();
    await runOn(databaseServerUrl(), [
      `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`,
    ]);
  });
}

function databaseServerUrl(): string {
  const serverUrl =
    process.env.TEST_DATABASE_URL ??
    process.env.PAYLOAD_MIGRATION_TEST_DATABASE_URI;
  if (!serverUrl) {
    throw new Error(
      "Set TEST_DATABASE_URL to a disposable local Postgres server.",
    );
  }
  assert.match(new URL(serverUrl).hostname, /^(?:localhost|127\.0\.0\.1)$/);
  return serverUrl;
}

async function startDrive(
  database: string,
  schemaVersion: 1 | 2,
): Promise<void> {
  const serverUrl = databaseServerUrl();
  await runOn(serverUrl, [`CREATE DATABASE ${database}`]);
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${database}`;
  if (schemaVersion === 1) {
    const [firstVersion = ""] = (await readFile("db/schema.sql", "utf8")).split(
      "-- Version 2",
    );
    await runOn(
      databaseUrl.href,
      firstVersion
        .split(";")
        .filter((statement) => statement.trim().length > 0),
    );
  } else {
    await Effect.runPromise(
      migrate.pipe(Effect.provide(databaseLayer(databaseUrl.href))),
    );
  }

  await new Promise<void>((resolve) => {
    teslaServer.listen(0, "127.0.0.1", resolve);
  });
  const teslaUrl = `http://127.0.0.1:${portOf(teslaServer.address())}`;
  Object.assign(process.env, {
    APP_URL: appUrl,
    DATABASE_URL: databaseUrl.href,
    TOKEN_ENCRYPTION_KEY: encryptionKey,
    TESLA_CLIENT_ID: "example-client",
    TESLA_CLIENT_SECRET: "example-secret",
    TESLA_REDIRECT_URI: `${appUrl}/auth/tesla/callback`,
    TESLA_AUTHORIZATION_ENDPOINT: `${teslaUrl}/authorize`,
    TESLA_TOKEN_ENDPOINT: `${teslaUrl}/token`,
    TESLA_FLEET_API_BASE_URL: teslaUrl,
    BENT_DRIVE_ADMIN_GITHUB_USERS: "owner",
    BENT_DRIVE_ALLOWED_GITHUB_USERS: "listed",
  });
}

function portOf(address: AddressInfo | string | null): number {
  assert.ok(address !== null && typeof address === "object");
  return address.port;
}

function runOn(url: string, statements: readonly string[]): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      for (const statement of statements) {
        yield* sql.unsafe(statement);
      }
    }).pipe(Effect.provide(databaseLayer(url))),
  );
}

function databaseLayer(url: string) {
  return PgClient.layer({ url: Redacted.make(url) });
}

/** Runs one statement against the app's database. */
export function query(statement: string, parameters: unknown[] = []) {
  return runApp(
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      return yield* sql.unsafe<Record<string, unknown>>(statement, parameters);
    }),
  );
}

/**
 * Runs two overlapping requests in a fixed order. Another connection runs
 * `hold`, which stops the first request partway, until the second one is
 * waiting too or has finished.
 */
export function overlap<A, B>(
  hold: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  const requests = Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    let finished = false;
    const waitForBlocked = (count: number) =>
      Effect.gen(function* () {
        let blocked = 0;
        while (blocked < count && !finished) {
          yield* Effect.sleep("20 millis");
          const waiting = yield* sql`
            SELECT DISTINCT waiting.pid
            FROM pg_locks waiting
            INNER JOIN pg_locks held ON held.pid = waiting.pid
            INNER JOIN pg_database d ON d.oid = held.database
            WHERE NOT waiting.granted AND d.datname = CURRENT_DATABASE()
          `;
          blocked = waiting.length;
        }
      });
    const track = <Result>(request: Promise<Result>) =>
      request.finally(() => {
        finished = true;
      });
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql.unsafe(hold);
        const firstResult = track(first());
        yield* waitForBlocked(1);
        assert.equal(finished, false, "The first request was not held.");
        const secondResult = track(second());
        yield* waitForBlocked(2);
        return { results: Promise.all([firstResult, secondResult]) };
      }),
    );
  });
  const url = Redacted.make(process.env.DATABASE_URL ?? "");
  return Effect.runPromise(
    requests.pipe(Effect.provide(PgClient.layer({ url }))),
  ).then(({ results }) => results);
}

export const epoch = () => Math.floor(Date.now() / 1_000);
const day = 86_400;

export const settings: AccessPolicy = {
  admins: { ids: [], usernames: ["owner"] },
  allowed: { ids: [], usernames: ["listed"] },
};

export interface Person {
  clerkUserId: string;
  github: { id: string; username: string };
}

export function person(username: string, id: string): Person {
  return { clerkUserId: `user_${id}`, github: { id, username } };
}

export function authorize(who: Person, policy = settings) {
  return runApp(
    authorizeGithubIdentity(
      randomUUID(),
      {
        clerkUserId: who.clerkUserId,
        githubUserId: who.github.id,
        githubUsername: who.github.username,
      },
      policy,
    ),
  );
}

async function authorizedUser(who: Person, policy = settings) {
  const authorization = await authorize(who, policy);
  assert.equal(authorization.status, "authorized");
  return authorization.user;
}

export async function authorizedUserId(
  who: Person,
  policy = settings,
): Promise<string> {
  return (await authorizedUser(who, policy)).id;
}

export function invite(account: string, days = 14) {
  return runApp(
    createInvite(
      randomUUID(),
      account,
      epoch() + days * day,
      "user_admin",
      "fingerprint",
    ),
  );
}

export async function registerClient(): Promise<string> {
  const clientId = `client_${randomUUID()}`;
  await runApp(registerOAuthClient(clientId, [redirectUri], null));
  return clientId;
}

/** Links a synthetic Tesla account and returns the unused authorization code. */
export async function linkTesla(
  who: Person,
  {
    clientId,
    clientRedirectUri = redirectUri,
    sessionExpiresAtEpoch = epoch() + 90 * day,
    teslaExpiresAtEpoch = epoch() + day,
    scopes = "tesla.read",
    teslaScopes = "vehicle_device_data",
  }: ConnectOptions = {},
) {
  const user = await authorizedUser(who);
  const connectingClientId = clientId ?? (await registerClient());
  const connectionId = randomUUID();
  const code = `code_${randomUUID()}`;
  const { keys } = await runApp(AppConfigService);
  const owner = [connectionId, user.id];
  const completed = await runApp(
    completeTeslaAuthorization(
      {
        id: connectionId,
        userId: user.id,
        accessTokenEncrypted: keys.seal("tesla-access-token", owner, "access"),
        refreshTokenEncrypted: keys.seal(
          "tesla-refresh-token",
          owner,
          "refresh",
        ),
        tokenVersion: 1,
        scopes: teslaScopes,
        expiresAtEpoch: teslaExpiresAtEpoch,
      },
      {
        userId: user.id,
        clerkUserId: who.clerkUserId,
        userGeneration: user.authorizationGeneration,
      },
      hashToken(code),
      {
        clientId: connectingClientId,
        redirectUri: clientRedirectUri,
        resource: mcpResource,
        scopes,
        codeChallenge: "challenge",
        familyId: randomUUID(),
        expiresAtEpoch: epoch() + 300,
        sessionExpiresAtEpoch,
      },
    ),
  );
  assert.ok(completed);
  return {
    clientId: connectingClientId,
    clientRedirectUri,
    code,
    connectionId,
    userId: user.id,
  };
}

export async function redeemCode(
  clientId: string,
  code: string,
  clientRedirectUri = redirectUri,
) {
  const accessToken = `access_${randomUUID()}`;
  const refreshToken = `refresh_${randomUUID()}`;
  const exchange = await runApp(
    exchangeAuthorizationCodeForTokens(
      hashToken(code),
      clientId,
      clientRedirectUri,
      mcpResource,
      "challenge",
      {
        accessTokenHash: hashToken(accessToken),
        refreshTokenHash: hashToken(refreshToken),
        accessExpiresAtEpoch: epoch() + day,
        refreshExpiresAtEpoch: epoch() + 90 * day,
      },
    ),
  );
  return { status: exchange.status, accessToken, refreshToken };
}

interface ConnectOptions {
  clientId?: string;
  clientRedirectUri?: string;
  sessionExpiresAtEpoch?: number;
  teslaExpiresAtEpoch?: number;
  scopes?: string;
  teslaScopes?: string;
}

export async function connect(who: Person, options: ConnectOptions = {}) {
  const link = await linkTesla(who, options);
  const tokens = await redeemCode(
    link.clientId,
    link.code,
    link.clientRedirectUri,
  );
  assert.equal(tokens.status, "issued");
  return { ...link, ...tokens };
}

/** Presents a refresh token and returns the outcome with the new tokens. */
export async function refresh(clientId: string, refreshToken: string) {
  const nextAccessToken = `access_${randomUUID()}`;
  const nextRefreshToken = `refresh_${randomUUID()}`;
  const rotation = await runApp(
    rotateRefreshToken(hashToken(refreshToken), clientId, mcpResource, {
      accessTokenHash: hashToken(nextAccessToken),
      refreshTokenHash: hashToken(nextRefreshToken),
      accessExpiresAtEpoch: epoch() + day,
      refreshExpiresAtEpoch: epoch() + 90 * day,
    }),
  );
  return {
    status: rotation.status,
    accessToken: nextAccessToken,
    refreshToken: nextRefreshToken,
  };
}

export async function readStatus(accessToken: string): Promise<number> {
  return (await mcp(mcpRequest(accessToken, toolCall()))).status;
}

export function toolCall(
  name = "tesla_list_vehicles",
  toolArguments: Record<string, unknown> = {},
) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: toolArguments },
  };
}

export function mcpRequest(accessToken: string, body: unknown): Request {
  return new Request(mcpResource, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export const toolResultSchema = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })),
    isError: z.boolean().optional(),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
  }),
});

export function formPost(
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
): Request {
  return new Request(`${appUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: appUrl,
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body: new URLSearchParams(fields).toString(),
  });
}
