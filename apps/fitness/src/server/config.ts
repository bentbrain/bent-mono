import { parsePublishableKey } from "@clerk/shared/keys";
export function accountServicesConfigured() {
  return Boolean(
    process.env.DATABASE_URL &&
    process.env.CLERK_SECRET_KEY &&
    process.env.VITE_CLERK_PUBLISHABLE_KEY,
  );
}

export function configurationReady() {
  return (
    accountServicesConfigured() &&
    (publicSignupEnabled() || allowedEmails().size > 0)
  );
}

export function publicSignupEnabled() {
  return process.env.FITNESS_PUBLIC_SIGNUP?.trim() === "enabled";
}

export function accountAccessMessage() {
  return publicSignupEnabled()
    ? "Verify your primary email address in Manage account to use Fitness."
    : "This account needs an invitation. Contact the app owner.";
}

/** Only App Store Connect's public TestFlight invitation format is accepted. */
export function testFlightInvite() {
  const link = process.env.FITNESS_TESTFLIGHT_URL?.trim() ?? "";
  return /^https:\/\/testflight\.apple\.com\/join\/[a-zA-Z0-9]+$/.test(link)
    ? link
    : null;
}
export function allowedEmails() {
  return new Set(
    (process.env.FITNESS_ALLOWED_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}
/** The Clerk Frontend API origin, which issues OAuth tokens to connected apps. */
export function authorizationServer() {
  const key = process.env.VITE_CLERK_PUBLISHABLE_KEY ?? "";
  const encoded = /^pk_(?:test|live)_(.+)$/.exec(key)?.[1];
  if (!encoded) return null;
  const host = Buffer.from(encoded, "base64")
    .toString("utf8")
    .replace(/\$$/, "");
  return /^[a-z0-9.-]+$/i.test(host) ? `https://${host}` : null;
}
/**
 * The canonical MCP endpoint. OAuth tokens must name it as their audience,
 * and discovery metadata advertises it. Local development sets
 * FITNESS_MCP_URL, for example http://127.0.0.1:3025/api/mcp.
 */
export function mcpResource() {
  const value =
    process.env.FITNESS_MCP_URL?.trim() || "https://fitness.bent.build/api/mcp";
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    const secure =
      url.protocol === "https:" || (local && url.protocol === "http:");
    return secure &&
      url.pathname === "/api/mcp" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
/**
 * The OAuth application IDs of the iPhone sync app, one per Clerk instance,
 * from the comma-separated FITNESS_DEVICE_CLIENT_IDS.
 */
export function deviceClientIds() {
  return new Set(
    (process.env.FITNESS_DEVICE_CLIENT_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}
/**
 * Whether assistants are told to request `fitness:targets`. Set
 * FITNESS_TARGETS_SCOPE to `enabled` once Clerk issues that scope; until
 * then a client requesting it couldn't sign in.
 */
export function targetsScopeEnabled() {
  return process.env.FITNESS_TARGETS_SCOPE?.trim() === "enabled";
}
/**
 * Whether assistants are told to request `fitness:plan`. Set
 * FITNESS_PLAN_SCOPE to `enabled` once Clerk issues that scope.
 */
export function planScopeEnabled() {
  return process.env.FITNESS_PLAN_SCOPE?.trim() === "enabled";
}
/** Device enrollment is on only when FITNESS_DEVICE_ENROLLMENT is `enabled`. */
export function deviceEnrollmentEnabled() {
  return process.env.FITNESS_DEVICE_ENROLLMENT?.trim() === "enabled";
}
/**
 * Whether the Clerk keys are usable: Clerk's own parser accepts the
 * publishable key, and the secret key has the `sk_test_` or `sk_live_` form.
 */
export function clerkKeysValid() {
  const publishable = process.env.VITE_CLERK_PUBLISHABLE_KEY?.trim() ?? "";
  const secret = process.env.CLERK_SECRET_KEY?.trim() ?? "";
  return (
    parsePublishableKey(publishable) !== null &&
    /^sk_(?:test|live)_\S+$/.test(secret)
  );
}
/**
 * The MCP endpoint when assistants can connect to it: the endpoint is valid
 * and account services and Clerk are configured. Otherwise null.
 */
export function assistantEndpoint() {
  const resource = mcpResource();
  return resource &&
    configurationReady() &&
    clerkKeysValid() &&
    authorizationServer()
    ? resource
    : null;
}

export function assistantSetupEndpoint() {
  const endpoint = assistantEndpoint();
  return planScopeEnabled() && endpoint && publicEndpoint(endpoint)
    ? endpoint
    : null;
}
/** Top-level names reserved for local, private or documentation use. */
const nonPublicNames = [
  "localhost",
  "local",
  "test",
  "example",
  "invalid",
  "internal",
  "lan",
  "alt",
  "onion",
];
/**
 * Whether hosted chat apps can be expected to reach an endpoint: HTTPS on
 * a public domain name. IP addresses, and names under reserved local or
 * special-use domains such as localhost, .local, .test or home.arpa,
 * don't count.
 */
export function publicEndpoint(resource: string) {
  const url = new URL(resource);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const labels = host.split(".");
  return (
    url.protocol === "https:" &&
    labels.length > 1 &&
    !host.startsWith("[") &&
    !/^[\d.]+$/.test(host) &&
    !nonPublicNames.includes(labels.at(-1) ?? "") &&
    !host.endsWith(".home.arpa")
  );
}
