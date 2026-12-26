import { Config, Context, Effect, Layer, Redacted, Schema } from "effect";

import { parseGithubAccounts } from "./access";
import { parseClimateSigner } from "./climate/settings";
import { KeyRing } from "./crypto";

import type { AccessPolicy } from "./access";
import type { ClimateSigner } from "./climate/settings";

export interface AppConfig {
  appUrl: string;
  mcpResource: string;
  protectedResourceMetadataUrl: string;
  databaseUrl: Redacted.Redacted<string>;
  keys: KeyRing;
  teslaClientId: string;
  teslaClientSecret: Redacted.Redacted<string>;
  teslaRedirectUri: string;
  teslaAuthorizationEndpoint: string;
  teslaTokenEndpoint: string;
  teslaFleetApiBaseUrl: string;
  teslaScopes: string;
  accessPolicy: AccessPolicy;
  allowLocalOAuthRedirects: boolean;
  mcpAccessTokenTtlSeconds: number;
  mcpRefreshTokenTtlSeconds: number;
  /** Longest time one connection lasts before the person must reconnect. */
  mcpSessionTtlSeconds: number;
  /** Null unless its settings are complete. Drive then only reads. */
  climateSigner: ClimateSigner | null;
}

export class AppConfigService extends Context.Service<
  AppConfigService,
  AppConfig
>()("@bent-drive/AppConfig") {}

// Accepts surrounding whitespace, such as a trailing newline in a provisioned value.
const TrimmedInt = Schema.Trim.pipe(
  Schema.decodeTo(Schema.NumberFromString),
  Schema.decodeTo(Schema.Int),
);

const rawConfig = Config.all({
  appUrl: Config.String("APP_URL"),
  databaseUrl: Config.Redacted("DATABASE_URL"),
  tokenEncryptionKey: Config.Redacted("TOKEN_ENCRYPTION_KEY"),
  previousTokenEncryptionKeys: Config.Redacted(
    "TOKEN_ENCRYPTION_PREVIOUS_KEYS",
  ).pipe(Config.withDefault(Redacted.make(""))),
  teslaClientId: Config.String("TESLA_CLIENT_ID"),
  teslaClientSecret: Config.Redacted("TESLA_CLIENT_SECRET"),
  teslaRedirectUri: Config.String("TESLA_REDIRECT_URI"),
  teslaAuthorizationEndpoint: Config.String(
    "TESLA_AUTHORIZATION_ENDPOINT",
  ).pipe(Config.withDefault("https://auth.tesla.com/oauth2/v3/authorize")),
  teslaTokenEndpoint: Config.String("TESLA_TOKEN_ENDPOINT").pipe(
    Config.withDefault(
      "https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token",
    ),
  ),
  teslaFleetApiBaseUrl: Config.String("TESLA_FLEET_API_BASE_URL").pipe(
    Config.withDefault("https://fleet-api.prd.na.vn.cloud.tesla.com"),
  ),
  teslaScopes: Config.String("TESLA_SCOPES").pipe(
    Config.withDefault("openid offline_access vehicle_device_data"),
  ),
  adminGithubUsers: Config.String("BENT_DRIVE_ADMIN_GITHUB_USERS"),
  allowedGithubUsers: Config.String("BENT_DRIVE_ALLOWED_GITHUB_USERS"),
  allowLocalOAuthRedirects: Config.Boolean("ALLOW_LOCAL_OAUTH_REDIRECTS").pipe(
    Config.withDefault(false),
  ),
  mcpAccessTokenTtlSeconds: Config.schema(
    TrimmedInt,
    "MCP_ACCESS_TOKEN_TTL_SECONDS",
  ).pipe(Config.withDefault(3_600)),
  mcpRefreshTokenTtlDays: Config.schema(
    TrimmedInt,
    "MCP_REFRESH_TOKEN_TTL_DAYS",
  ).pipe(Config.withDefault(90)),
  mcpSessionTtlDays: Config.schema(TrimmedInt, "MCP_SESSION_TTL_DAYS").pipe(
    Config.withDefault(90),
  ),
  climateSignerUrl: Config.String("CLIMATE_SIGNER_URL").pipe(
    Config.withDefault(""),
  ),
  climateSignerSigningKey: Config.Redacted("CLIMATE_SIGNER_SIGNING_KEY").pipe(
    Config.withDefault(Redacted.make("")),
  ),
});

const loadAppConfig = rawConfig.pipe(
  Effect.tap((config) =>
    (config.climateSignerUrl || reveal(config.climateSignerSigningKey)) &&
    !climateSignerFrom(config)
      ? Effect.logWarning("climate.signer.settings_invalid")
      : Effect.void,
  ),
  Effect.map((config) => {
    const appUrl = config.appUrl.replace(/\/$/, "");
    return {
      appUrl,
      mcpResource: `${appUrl}/mcp`,
      protectedResourceMetadataUrl: `${appUrl}/.well-known/oauth-protected-resource/mcp`,
      databaseUrl: strictTlsDatabaseUrl(config.databaseUrl),
      keys: new KeyRing(
        reveal(config.tokenEncryptionKey).trim(),
        reveal(config.previousTokenEncryptionKeys)
          .split(",")
          .map((key) => key.trim())
          .filter((key) => key.length > 0),
      ),
      teslaClientId: config.teslaClientId,
      teslaClientSecret: config.teslaClientSecret,
      teslaRedirectUri: config.teslaRedirectUri,
      teslaAuthorizationEndpoint: config.teslaAuthorizationEndpoint,
      teslaTokenEndpoint: config.teslaTokenEndpoint,
      teslaFleetApiBaseUrl: config.teslaFleetApiBaseUrl,
      teslaScopes: readOnlyTeslaScopes(config.teslaScopes),
      accessPolicy: {
        admins: parseGithubAccounts(config.adminGithubUsers),
        allowed: parseGithubAccounts(config.allowedGithubUsers),
      },
      allowLocalOAuthRedirects: config.allowLocalOAuthRedirects,
      mcpAccessTokenTtlSeconds: config.mcpAccessTokenTtlSeconds,
      mcpRefreshTokenTtlSeconds: config.mcpRefreshTokenTtlDays * 24 * 60 * 60,
      mcpSessionTtlSeconds: config.mcpSessionTtlDays * 24 * 60 * 60,
      climateSigner: climateSignerFrom(config),
    };
  }),
  Effect.withSpan("config.load"),
);

function climateSignerFrom(config: {
  appUrl: string;
  climateSignerUrl: string;
  climateSignerSigningKey: Redacted.Redacted<string>;
}): ClimateSigner | null {
  return parseClimateSigner(
    config.climateSignerUrl,
    reveal(config.climateSignerSigningKey),
    config.appUrl,
  );
}

export const AppConfigLive = Layer.effect(AppConfigService, loadAppConfig);

export function reveal(value: Redacted.Redacted<string>): string {
  return Redacted.value(value);
}

const supportedTeslaScopes: readonly string[] = [
  "openid",
  "offline_access",
  "vehicle_device_data",
];

// Configuration can narrow the Tesla permissions Drive requests but never
// widen them. A new permission needs a code change and its own consent text,
// as for the one that climate changes add in scopes.ts.
function readOnlyTeslaScopes(value: string): string {
  return value
    .split(/\s+/)
    .filter((scope) => supportedTeslaScopes.includes(scope))
    .join(" ");
}

// Every database outside this machine must present a certificate that matches
// its host name, whatever the URL asks for.
export function strictTlsDatabaseUrl(
  value: Redacted.Redacted<string>,
): Redacted.Redacted<string> {
  const url = new URL(Redacted.value(value));
  const hosts = [url.hostname, ...url.searchParams.getAll("host")].filter(
    (host) => host.length > 0,
  );
  if (!hosts.every(isLocalDatabaseHost)) {
    url.searchParams.set("sslmode", "verify-full");
  }
  return Redacted.make(url.toString());
}

function isLocalDatabaseHost(host: string): boolean {
  return (
    host.startsWith("/") ||
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)
  );
}
