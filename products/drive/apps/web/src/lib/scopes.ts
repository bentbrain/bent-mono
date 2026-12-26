import type { AppConfig } from "./config";

export const readScope = "tesla.read";
/** Lets an app ask for climate changes. A person still approves each one. */
export const climateScope = "tesla.climate";

/** The Tesla permission behind the climate scope. */
export const teslaCommandScope = "vehicle_cmds";

// Access that can lead to a change ends sooner than access that only reads.
export const climateAccessTtlSeconds = 10 * 60;
export const climateSessionTtlSeconds = 7 * 24 * 60 * 60;

const descriptions = new Map([
  [
    readScope,
    "Read your linked vehicles and their battery, range, charging, lock, cabin climate and Sentry status",
  ],
  [
    climateScope,
    "Ask to set the cabin temperature or turn Pet Mode on. You approve each request with your passkey",
  ],
]);

/** What the consent page says about a scope. Never grant one without it. */
export function describeScope(scope: string): string | undefined {
  return descriptions.get(scope);
}

/** The scopes this deployment grants. */
export function offeredScopes({
  climateSigner,
}: Pick<AppConfig, "climateSigner">): string[] {
  return climateSigner ? [readScope, climateScope] : [readScope];
}

export function hasScope(scopes: string, scope: string): boolean {
  return scopes.split(/\s+/).includes(scope);
}

export function withoutScope(scopes: string, removed: string): string {
  return scopes
    .split(/\s+/)
    .filter((scope) => scope !== removed)
    .join(" ");
}

/** The Tesla permissions to request for a set of Drive scopes. */
export function teslaScopesFor(
  scopes: string,
  config: Pick<AppConfig, "climateSigner" | "teslaScopes">,
): string {
  return config.climateSigner && hasScope(scopes, climateScope)
    ? `${config.teslaScopes} ${teslaCommandScope}`
    : config.teslaScopes;
}
