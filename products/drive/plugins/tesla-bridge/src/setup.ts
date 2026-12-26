import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { z } from "zod";

import {
  defaultTeslaConfigDirectory,
  defaultTeslaTokenFile,
  loadTeslaEnvironment,
} from "./config.js";
import { normalizeVehicleState, vehicleDisplayName } from "./domain.js";
import { requirePrivateDirectory, writePrivateJson } from "./private-files.js";
import { endpointSchema, fetchTesla } from "./request.js";
import { TeslaTokenStore } from "./token-store.js";

const setupEnvironmentSchema = z.object({
  TESLA_APP_DOMAIN: z.string().min(1),
  TESLA_REDIRECT_URI: z.string().url(),
  TESLA_FLEET_API_BASE_URL: endpointSchema,
  TESLA_SCOPES: z.string().min(1),
  TESLA_CLIENT_ID: z.string().min(1),
  TESLA_CLIENT_SECRET: z.string().min(1),
  TESLA_TOKEN_FILE: z.string().min(1).optional(),
  TESLA_TOKEN_ENDPOINT: endpointSchema.default(
    "https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token",
  ),
});

const partnerTokenSchema = z.object({ access_token: z.string().min(1) });
const oauthStateSchema = z.object({
  state: z.string().min(32),
  nonce: z.string().min(32),
  createdAt: z.string().datetime(),
  redirectUri: z.string().url(),
  scopes: z.string().min(1),
});
const callbackFileSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
});
const vehiclesResponseSchema = z.object({
  response: z.array(
    z.object({
      display_name: z.string().nullable().optional(),
      state: z.string().optional(),
    }),
  ),
});

type SetupConfig = z.infer<typeof setupEnvironmentSchema>;

// The same time that Drive allows for a Tesla sign-in.
const signInTtlMs = 10 * 60 * 1_000;

const command = process.argv[2];

try {
  const config = setupEnvironmentSchema.parse(loadTeslaEnvironment());
  switch (command) {
    case undefined:
      throw new Error(
        "Usage: setup <register|authorize-url|exchange-code --code-file PATH|check>",
      );
    case "register":
      await registerPartner(config);
      break;
    case "authorize-url":
      await printAuthorizationUrl(config);
      break;
    case "exchange-code":
      await exchangeAuthorizationCode(config, requireOption("--code-file"));
      break;
    case "check":
      await checkConnection(config);
      break;
    default:
      throw new Error(
        "Usage: setup <register|authorize-url|exchange-code --code-file PATH|check>",
      );
  }
} catch (error) {
  const message =
    error instanceof Error ? error.message : "Tesla setup failed.";
  console.error(message);
  process.exitCode = 1;
}

async function registerPartner(config: SetupConfig): Promise<void> {
  const partnerToken = await createPartnerToken(config);
  if (await publicKeyIsRegistered(config, partnerToken)) {
    console.log(
      `Partner account already registered for ${config.TESLA_APP_DOMAIN}.`,
    );
    return;
  }

  const response = await fetchTesla(
    new URL("/api/1/partner_accounts", config.TESLA_FLEET_API_BASE_URL),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${partnerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ domain: config.TESLA_APP_DOMAIN }),
    },
  );
  if (!response.ok && response.status !== 409) {
    throw new Error(
      `Tesla partner registration failed with HTTP ${response.status}.`,
    );
  }
  if (!(await publicKeyIsRegistered(config, partnerToken))) {
    throw new Error(
      "Tesla did not return the registered public key after registration.",
    );
  }
  console.log(`Partner account registered for ${config.TESLA_APP_DOMAIN}.`);
}

async function createPartnerToken(config: SetupConfig): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: config.TESLA_CLIENT_ID,
    client_secret: config.TESLA_CLIENT_SECRET,
    audience: config.TESLA_FLEET_API_BASE_URL,
    scope: "openid vehicle_device_data",
  });
  const response = await fetchTesla(config.TESLA_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const responseBody: unknown = await response.json();
  if (!response.ok) {
    throw new Error(
      `Tesla partner-token request failed with HTTP ${response.status}.`,
    );
  }
  return partnerTokenSchema.parse(responseBody).access_token;
}

async function publicKeyIsRegistered(
  config: SetupConfig,
  partnerToken: string,
): Promise<boolean> {
  const url = new URL(
    "/api/1/partner_accounts/public_key",
    config.TESLA_FLEET_API_BASE_URL,
  );
  url.searchParams.set("domain", config.TESLA_APP_DOMAIN);
  const response = await fetchTesla(url, {
    headers: { authorization: `Bearer ${partnerToken}` },
  });
  return response.ok;
}

async function printAuthorizationUrl(config: SetupConfig): Promise<void> {
  const state = randomBytes(32).toString("hex");
  const nonce = randomBytes(32).toString("hex");
  const stateFile = oauthStateFile();
  const pending = oauthStateSchema.parse({
    state,
    nonce,
    createdAt: new Date().toISOString(),
    redirectUri: config.TESLA_REDIRECT_URI,
    scopes: config.TESLA_SCOPES,
  });
  await writePrivateJson(stateFile, pending);

  const url = new URL("https://auth.tesla.com/oauth2/v3/authorize");
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.TESLA_CLIENT_ID,
    redirect_uri: config.TESLA_REDIRECT_URI,
    scope: config.TESLA_SCOPES,
    state,
    nonce,
    locale: "en-AU",
    prompt_missing_scopes: "true",
    require_requested_scopes: "true",
  }).toString();
  console.log(url.toString());
}

async function exchangeAuthorizationCode(
  config: SetupConfig,
  codeFile: string,
): Promise<void> {
  const pending = oauthStateSchema.parse(
    JSON.parse(await readFile(oauthStateFile(), "utf8")),
  );
  const callback = callbackFileSchema.parse(
    JSON.parse(await readFile(codeFile, "utf8")),
  );
  const age = Date.now() - Date.parse(pending.createdAt);
  const isExpired = age < 0 || age > signInTtlMs;
  if (!isExpired && callback.state !== pending.state) {
    throw new Error(
      "Tesla OAuth state did not match the pending authorization request.",
    );
  }

  // Check that the tokens can be stored before using up the sign-in.
  const tokenFile = config.TESLA_TOKEN_FILE ?? defaultTeslaTokenFile();
  await requirePrivateDirectory(dirname(tokenFile));

  try {
    // Each sign-in works once, whether or not the exchange succeeds.
    await rm(oauthStateFile());
    if (isExpired) {
      throw new Error(
        "The Tesla sign-in expired. Run authorize-url again and finish within 10 minutes.",
      );
    }
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: config.TESLA_CLIENT_ID,
      client_secret: config.TESLA_CLIENT_SECRET,
      code: callback.code,
      audience: config.TESLA_FLEET_API_BASE_URL,
      redirect_uri: pending.redirectUri,
      scope: pending.scopes,
    });
    const response = await fetchTesla(config.TESLA_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    const responseBody: unknown = await response.json();
    if (!response.ok) {
      throw new Error(
        `Tesla authorization-code exchange failed with HTTP ${response.status}.`,
      );
    }
    await new TeslaTokenStore(
      tokenFile,
      config.TESLA_TOKEN_ENDPOINT,
    ).saveResponse(responseBody);
    console.log(`Tesla OAuth tokens stored securely at ${tokenFile}.`);
  } finally {
    await rm(codeFile, { force: true });
  }
}

async function checkConnection(config: SetupConfig): Promise<void> {
  const tokenFile = config.TESLA_TOKEN_FILE ?? defaultTeslaTokenFile();
  const accessToken = await new TeslaTokenStore(
    tokenFile,
    config.TESLA_TOKEN_ENDPOINT,
  ).getAccessToken(config.TESLA_CLIENT_ID);
  const response = await fetchTesla(
    new URL("/api/1/vehicles", config.TESLA_FLEET_API_BASE_URL),
    {
      headers: { authorization: `Bearer ${accessToken}` },
    },
  );
  const responseBody: unknown = await response.json();
  if (!response.ok) {
    throw new Error(`Tesla vehicle check failed with HTTP ${response.status}.`);
  }
  const vehicles = vehiclesResponseSchema.parse(responseBody).response;
  console.log(`Connected to ${vehicles.length} vehicle(s).`);
  for (const vehicle of vehicles) {
    console.log(
      `- ${vehicleDisplayName(vehicle.display_name, "Unnamed vehicle")}: ${normalizeVehicleState(vehicle.state)}`,
    );
  }
}

function oauthStateFile(): string {
  return join(defaultTeslaConfigDirectory(), "oauth-state.json");
}

function requireOption(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value) {
    throw new Error(`${name} is required.`);
  }
  return value;
}
