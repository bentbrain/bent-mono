import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, before } from "node:test";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect, Redacted } from "effect";
import { z } from "zod";

import type { AccessPolicy } from "@/lib/access";
import { hashToken, seal } from "@/lib/crypto";
import {
  authorizeGithubIdentity,
  completeTeslaAuthorization,
  createInvite,
  exchangeAuthorizationCodeForTokens,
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
export const tesla = {
  requests: new Array<{ path: string; authorization: string | undefined }>(),
  vehicleName: "Nova",
  chargingState: "Charging",
  stallTokenRequests: false,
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
      send({
        access_token: `tesla-access-${randomUUID()}`,
        refresh_token: `tesla-refresh-${randomUUID()}`,
        expires_in: 28_800,
      });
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
export function setupDrive(environment: Record<string, string> = {}): void {
  const database = `drive_test_${randomUUID().replaceAll("-", "")}`;
  before(() => startDrive(database, environment));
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
  environment: Record<string, string>,
): Promise<void> {
  const serverUrl = databaseServerUrl();
  await runOn(serverUrl, [`CREATE DATABASE ${database}`]);
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${database}`;
  const schema = await readFile("db/schema.sql", "utf8");
  await runOn(
    databaseUrl.href,
    schema.split(";").filter((statement) => statement.trim().length > 0),
  );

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
    ...environment,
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
    }).pipe(Effect.provide(PgClient.layer({ url: Redacted.make(url) }))),
  );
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

export async function authorizedUserId(
  who: Person,
  policy = settings,
): Promise<string> {
  const authorization = await authorize(who, policy);
  assert.equal(authorization.status, "authorized");
  return authorization.user.id;
}

export function invite(account: string, days = 14) {
  return runApp(
    createInvite(
      randomUUID(),
      account,
      epoch() + days * day,
      randomUUID(),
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
  userId: string,
  clerkUserId: string,
  {
    teslaExpiresAtEpoch = epoch() + day,
  }: { teslaExpiresAtEpoch?: number } = {},
) {
  const clientId = await registerClient();
  const connectionId = randomUUID();
  const code = `code_${randomUUID()}`;
  const completed = await runApp(
    completeTeslaAuthorization(
      {
        id: connectionId,
        accessTokenEncrypted: seal(`access-${connectionId}`, encryptionKey),
        refreshTokenEncrypted: seal(`refresh-${connectionId}`, encryptionKey),
        tokenVersion: 1,
        scopes: "vehicle_device_data",
        expiresAtEpoch: teslaExpiresAtEpoch,
      },
      userId,
      clerkUserId,
      hashToken(code),
      {
        clientId,
        connectionId,
        redirectUri,
        resource: mcpResource,
        scopes: "tesla.read",
        codeChallenge: "challenge",
      },
      epoch() + 300,
      randomUUID(),
    ),
  );
  return { clientId, code, completed, connectionId };
}

export async function redeemCode(clientId: string, code: string) {
  const accessToken = `access_${randomUUID()}`;
  const refreshToken = `refresh_${randomUUID()}`;
  const record = await runApp(
    exchangeAuthorizationCodeForTokens(
      hashToken(code),
      clientId,
      redirectUri,
      mcpResource,
      "challenge",
      {
        accessTokenHash: hashToken(accessToken),
        refreshTokenHash: hashToken(refreshToken),
        accessExpiresAtEpoch: epoch() + day,
        refreshExpiresAtEpoch: epoch() + day,
      },
    ),
  );
  return record ? { accessToken, refreshToken } : null;
}

export async function connect(
  who: Person,
  options: { teslaExpiresAtEpoch?: number } = {},
) {
  const userId = await authorizedUserId(who);
  const link = await linkTesla(userId, who.clerkUserId, options);
  const tokens = await redeemCode(link.clientId, link.code);
  assert.ok(tokens);
  return { ...link, ...tokens, userId };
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
