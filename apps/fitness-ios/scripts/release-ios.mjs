// Release checks for bent Fitness, run by the Deploy Fitness iOS workflow
// (.github/workflows/deploy-fitness-ios.yml). The workflow's build job builds the
// app on its runner with `eas build --local`, and its submit job verifies the
// archive and submits it from a fresh runner. Both run the EAS CLI with the Expo
// token in the steps that need it; these subcommands check what those steps read
// and write, in files under $RUNNER_TEMP. Only archive-key and open-archive read
// the token, to derive the key that protects the archive between the jobs.
//
//   check-config [--out <path>] [--static-dir <dir>]
//   check-profile --eas-package <eas-cli package.json> --plugin-package <eas-cli-local-build-plugin package.json>
//   oauth-env --env-file <eas env:list output> --out <path>
//   oauth-value --oauth-file <oauth-env output> --name issuer|clientId
//   admit [--check-privacy]   (reads RELEASE_OAUTH_* from its step)
//   same-oauth --expected <oauth-env output> --current <oauth-env output>
//   same-quality --initial <path> --current <path>
//   submissions-query --build-list <eas build:list JSON> --sha <sha> --out <path>
//   check-no-submissions --build-list <path> --sha <sha> --file <EAS GraphQL reply>
//   check-no-earlier-submit --sha <sha>   (reads GH_TOKEN, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT)
//   archive-key --sha <sha> --out <path>   (reads EXPO_TOKEN and GITHUB_RUN_ID)
//   record-build-job --sha <sha> --out <path> --handoff <path>   (from local-build-plugin.sh)
//   run-build-plugin --handoff <path> --plugin <eas-cli-local-build-plugin bin/run>
//   build-phase --log <eas build log>
//   check-build-log --log <eas build log>
//   seal-archive --archive <ipa> --expected <record-build-job output> --quality <qualification>
//                --previous <previous release file> --oauth-file <path> --key-file <archive-key output>
//                --sha <sha> --out <sealed file> --github-output <path>
//   open-archive --sealed <sealed file> --sha <sha> --oauth-file <path> --archive-out <ipa> --expected-out <path>
//                --quality-out <path> --previous <path>   (reads BUILT_RELEASE, EXPO_TOKEN and GITHUB_RUN_ID)
//   verify-archive --archive <ipa> --expected <build job record> --oauth-file <path> --work-dir <dir> --out <path>
//   submission-query --submit-output <eas submit output> --out <path>
//   submission-status --query <submission-query output> --file <EAS GraphQL reply>
//   summary --file <verify-archive output> --sha <sha> [--status <status>]
//
// Nothing here prints the build output or a provider's reply: build-phase
// prints only a known EAS build phase name or a fixed message, and the other
// checks print only values they have validated.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  bundleIds,
  checkAppContents,
  checkAppEntitlements,
  checkExtensionContents,
  checkExtensionEntitlements,
  checkExtensionInfoPlist,
  checkInfoPlist,
  checkSignedWatchEntitlements,
  checkWatchInfoPlist,
  extensionBinary,
  extensionBundleId,
  watchBundle,
} from "./artifact.mjs";

const app = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repoRoot = resolve(app, "../..");
const FITNESS_ORIGIN = "https://fitness.bent.build";
const REPOSITORY = "bentbrain/bent-mono";
const WORKFLOW = "deploy-fitness-ios.yml";
const XCODE = "26.6";
const IMAGE = "macos-tahoe-26.5-xcode-26.6";
const SHA = /^[a-f0-9]{40}$/;
const MINUTE = 60_000;
/** A check's own failure. Its message is fixed text and validated values only, never response content. */
export class ReleaseError extends Error {}
const fail = (message) => {
  throw new ReleaseError(message);
};

/** An EAS build or submission ID: a string in UUID form. */
export const isUuid = (value) =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** The codes Fitness's `/api/health/devices/ready` replies with (apps/fitness/src/server/devices.ts). */
export const readinessCodes = new Set([
  "enrollment_unavailable",
  "client_not_allowed",
  "invalid_request",
  "rate_limited",
]);

/**
 * The OAuth 2.0 error codes Clerk's authorize steps return: the authorization
 * error codes (RFC 6749, section 4.1.2.1), and `invalid_client` (section 5.2),
 * which Clerk returns for an unknown client.
 */
export const oauthErrorCodes = new Set([
  "invalid_request",
  "invalid_client",
  "unauthorized_client",
  "access_denied",
  "unsupported_response_type",
  "invalid_scope",
  "server_error",
  "temporarily_unavailable",
]);

/** A provider's error code, shown only when it is one of `known`; anything else is left out. */
export const knownCode = (known, code) => (typeof code === "string" && known.has(code) ? code : null);

/** A CFBundleShortVersionString or CFBundleVersion: one to three period-separated whole numbers. */
export const isBundleVersion = (value) =>
  typeof value === "string" && value.length <= 18 && /^\d{1,6}(\.\d{1,6}){0,2}$/.test(value);

/** The statuses a release reports. */
const releaseStatuses = new Set(["built", "submitted"]);

/** Runs a macOS tool with a hard time limit and returns its output. */
function tool(command, args, { input, timeout = MINUTE } = {}) {
  return execFileSync(command, args, {
    input,
    timeout,
    killSignal: "SIGKILL",
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

// ---------------------------------------------------------------- checks

/** A syntactically valid OAuth client ID that no Fitness deployment lists. */
export const unlistedClient = "release-check-unlisted-client";

/**
 * Fitness production must have enrollment on and accept tokens from the
 * build's OAuth client. `listed` is its reply for that client and `unlisted`
 * for one no deployment lists, which shows the deployment checks client IDs.
 */
export function checkReadiness(listed, unlisted) {
  const code = (reply) => {
    const known = knownCode(readinessCodes, reply.body?.code);
    return known ? `, ${known}` : "";
  };
  if (unlisted.status !== 403 || unlisted.body?.code !== "client_not_allowed")
    fail(
      `Fitness production does not check OAuth client IDs for readiness (HTTP ${unlisted.status}${code(unlisted)}). Release Fitness first.`,
    );
  if (listed.status !== 200 || listed.body?.enrollment !== "enabled")
    fail(
      `Fitness production is not ready to enroll devices with this build's OAuth client (HTTP ${listed.status}${code(listed)}).`,
    );
}

/** GET with a time limit and no redirects; 429 replies are retried once after Retry-After. */
async function getJson(url) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    const retry = Number(response.headers.get("retry-after"));
    if (response.status === 429 && attempt === 0 && retry > 0 && retry <= 60) {
      await new Promise((wake) => setTimeout(wake, retry * 1000));
      continue;
    }
    let body;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    return { status: response.status, body };
  }
}

async function readiness(clientId) {
  const ready = `${FITNESS_ORIGIN}/api/health/devices/ready?clientId=`;
  checkReadiness(
    await getJson(ready + encodeURIComponent(clientId)),
    await getJson(ready + encodeURIComponent(unlistedClient)),
  );
}

/** Fitness production must name the build's OAuth issuer as its only authorization server. */
export function checkProtectedResource(metadata, issuer) {
  if (metadata?.resource !== `${FITNESS_ORIGIN}/api/mcp`)
    fail("Fitness production's protected-resource metadata names another resource.");
  if (JSON.stringify(metadata.authorization_servers) !== JSON.stringify([issuer]))
    fail("Fitness production uses another OAuth issuer than the production EAS environment.");
}

/** The privacy policy App Store Connect links to must be served. */
export function checkPrivacyPage(status, text) {
  if (status !== 200 || !text.includes("bent Fitness privacy"))
    fail(`${FITNESS_ORIGIN}/privacy is not serving the privacy policy (HTTP ${status}).`);
}

async function privacyPage() {
  const response = await fetch(`${FITNESS_ORIGIN}/privacy`, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  checkPrivacyPage(response.status, await response.text());
}

/** `NAME=value` lines from `eas env:list --format short`. */
export function parseEnvList(text) {
  const variables = {};
  for (const line of text.split("\n")) {
    // eslint-disable-next-line no-control-regex -- strips the ANSI colour codes from command output.
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.replace(/\u001b\[[0-9;]*m/g, "").trim());
    if (match) variables[match[1]] = match[2];
  }
  return variables;
}

/** The production EAS environment's OAuth settings, which the app build reads. */
export function checkOAuthSettings(variables) {
  const issuer = variables.FITNESS_OAUTH_ISSUER;
  const clientId = variables.FITNESS_OAUTH_CLIENT_ID;
  if (typeof issuer !== "string" || typeof clientId !== "string" || !issuer || !clientId)
    fail("Set FITNESS_OAUTH_ISSUER and FITNESS_OAUTH_CLIENT_ID in the production EAS environment.");
  if (!/^https:\/\/[A-Za-z0-9.-]+$/.test(issuer.replace(/\/$/, "")))
    fail("FITNESS_OAUTH_ISSUER must be an HTTPS origin.");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(clientId))
    fail("FITNESS_OAUTH_CLIENT_ID must be letters, digits, hyphens or underscores.");
  return { issuer: issuer.replace(/\/$/, ""), clientId };
}

/**
 * The scopes the app requests when it signs in. Keep this equal to the
 * scopes in src/config/variants.ts; tests/release.test.mjs checks it.
 */
export const appScope = "openid offline_access fitness:read fitness:write fitness:health:enroll";

/** Clerk must offer every scope the app requests, with PKCE S256. */
export function checkAuthorizationServer(metadata, issuer) {
  if (metadata?.issuer?.replace(/\/$/, "") !== issuer) fail("The OAuth issuer's metadata names another issuer.");
  for (const scope of appScope.split(" "))
    if (!metadata.scopes_supported?.includes(scope)) fail(`The OAuth issuer does not offer the ${scope} scope.`);
  if (!metadata.code_challenge_methods_supported?.includes("S256")) fail("The OAuth issuer does not offer PKCE S256.");
}

/** The authorization parameters Clerk must carry, unchanged, through each step of its flow. */
const authorizationParameters = [
  "client_id",
  "redirect_uri",
  "scope",
  "resource",
  "state",
  "code_challenge",
  "code_challenge_method",
  "response_type",
];

/** Whether `url` carries exactly `expected`'s authorization parameters, each once, and nothing else. */
export function carriesParameters(url, expected) {
  const keys = [...url.searchParams.keys()];
  return (
    keys.length === authorizationParameters.length &&
    authorizationParameters.every(
      (name) => url.searchParams.getAll(name).length === 1 && url.searchParams.get(name) === expected.get(name),
    )
  );
}

/** An HTTPS URL on the default port, with no user information or fragment, not even a bare "#". */
export function plainHttps(url) {
  // `hash` is "" for a bare trailing "#", which the serialized URL keeps.
  return url.protocol === "https:" && url.port === "" && !url.username && !url.password && !url.href.includes("#");
}

/** The redirect statuses an authorization step may answer with. */
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

/**
 * Clerk's sign-in page for this instance, from the instance's own
 * environment on the issuer origin: an HTTPS `/sign-in` page. Its origin is
 * the accounts host the authorization flow must use.
 */
export function signInPage(environment) {
  let page;
  try {
    page = new URL(environment?.display_config?.sign_in_url ?? "");
  } catch {
    fail("The OAuth issuer's environment names no sign-in page.");
  }
  if (!plainHttps(page) || page.pathname !== "/sign-in" || page.search)
    fail("The OAuth issuer's sign-in page is not an HTTPS /sign-in page.");
  return page;
}

/**
 * Clerk must know the build's OAuth client with its redirect URI and scope.
 * This starts an authorization request the way the app does, without
 * following redirects or signing in, so it grants nothing. Clerk's flow is
 * checked step by step, with every redirect exact:
 *
 * 1. The issuer's `/oauth/authorize` either redirects to its own
 *    `/oauth/authorize/continue`, or sends the browser to the instance's
 *    sign-in page returning to its own `/oauth/authorize-with-immediate-redirect`.
 *    Clerk instances use one flow or the other.
 * 2. That step checks the client. It answers an unknown client with
 *    `invalid_client`, a redirect URI the client does not have with
 *    `invalid_request`, and a scope the client may not request with an
 *    `invalid_scope` redirect to the app. A known client goes to the sign-in
 *    page again, returning to `/oauth-consent` on the accounts host.
 *
 * Every hop must carry the request's eight authorization parameters
 * exactly. Anything else stops the release.
 */
export async function checkClientAtIssuer(
  { authorizationEndpoint, issuer, clientId, redirectUri, resource, scope = appScope },
  fetchImpl = fetch,
) {
  const origin = new URL(issuer).origin;
  const endpoint = new URL(authorizationEndpoint ?? "", issuer);
  if (endpoint.origin !== origin || endpoint.pathname !== "/oauth/authorize")
    fail("The OAuth issuer's authorization endpoint is not its own /oauth/authorize.");
  const refused = (detail) => fail(`Clerk does not accept the build's OAuth client for this app (${detail}).`);
  const get = (url) => fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) });

  const environment = await get(`${origin}/v1/environment`);
  if (environment.status !== 200) refused(`its environment replied HTTP ${environment.status}`);
  const signIn = signInPage(await environment.json());

  const verifier = randomBytes(48).toString("base64url");
  endpoint.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    resource,
    state: randomBytes(16).toString("base64url"),
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  const expected = endpoint.searchParams;

  /** The redirect target of `response`, or a refusal naming Clerk's answer. */
  const redirectOf = async (response, url) => {
    const location = response.headers.get("location");
    if (!redirectStatuses.has(response.status) || !location) {
      let code;
      try {
        code = (await response.json())?.error;
      } catch {
        code = undefined;
      }
      const known = knownCode(oauthErrorCodes, code);
      refused(`HTTP ${Number(response.status)}${known ? `, ${known}` : ""}`);
    }
    await response.body?.cancel();
    if (location.startsWith(redirectUri))
      refused(knownCode(oauthErrorCodes, new URL(location).searchParams.get("error")) ?? "redirected to the app");
    return new URL(location, url);
  };

  /** One step: a redirect to the sign-in page that returns to `back` with the parameters. */
  const step = async (url, back, response) => {
    const page = await redirectOf(response ?? (await get(url)), url);
    if (
      !plainHttps(page) ||
      page.origin !== signIn.origin ||
      page.pathname !== signIn.pathname ||
      [...page.searchParams.keys()].join() !== "redirect_url"
    )
      refused("a redirect to another page than the instance's sign-in");
    let returning;
    try {
      returning = new URL(page.searchParams.get("redirect_url"));
    } catch {
      refused("a sign-in redirect without a return address");
    }
    if (!plainHttps(returning) || returning.origin !== back.origin || returning.pathname !== back.pathname)
      refused(`a sign-in redirect returning to another page than ${back.pathname}`);
    if (!carriesParameters(returning, expected)) refused("a sign-in redirect with changed authorization parameters");
    return returning;
  };

  const first = await get(endpoint.href);
  const target = first.headers.get("location");
  const direct = target && !target.startsWith(redirectUri) ? new URL(target, endpoint) : null;
  let check;
  if (
    direct &&
    redirectStatuses.has(first.status) &&
    direct.origin === origin &&
    direct.pathname === "/oauth/authorize/continue"
  ) {
    await first.body?.cancel();
    if (!plainHttps(direct) || !carriesParameters(direct, expected))
      refused("a continuation with changed authorization parameters");
    check = direct;
  } else {
    check = await step(endpoint.href, new URL("/oauth/authorize-with-immediate-redirect", origin), first);
  }
  await step(check.href, new URL("/oauth-consent", signIn.origin));
}

/** The EAS project ID that app.config.ts commits. */
export function projectIdFrom(appConfigSource) {
  const match = /projectId:\s*"([0-9a-f-]{36})"/.exec(appConfigSource);
  if (!match) fail("app.config.ts must name the EAS project ID.");
  return match[1];
}

/** Merges two build profiles as eas-json does: `env`, `ios` and `android` merge key by key. */
function mergeProfiles(base, update) {
  const result = { ...base, ...update };
  if (base.env && update.env) result.env = { ...base.env, ...update.env };
  if (base.android && update.android) result.android = mergeProfiles(base.android, update.android);
  if (base.ios && update.ios) result.ios = mergeProfiles(base.ios, update.ios);
  return result;
}

/** A build profile with its `extends` chain applied, as eas-json 27.11.0 resolves it. */
export function resolveProfile(profiles, name, depth = 0) {
  if (depth >= 5) fail("eas.json has too long a chain of profile extensions, or a cycle.");
  const profile = profiles?.[name];
  if (!profile || typeof profile !== "object") fail(`eas.json has no usable "${name}" profile.`);
  const own = { ...profile };
  delete own.extends;
  return profile.extends === undefined ? own : mergeProfiles(resolveProfile(profiles, profile.extends, depth + 1), own);
}

/**
 * The settings an iOS build of `name` uses, as EAS resolves them: the
 * resolved profile, then its `ios` settings over the common ones, then
 * EAS's defaults under both.
 */
export function effectiveIosProfile(profiles, name) {
  const resolved = resolveProfile(profiles, name);
  const common = { ...resolved };
  delete common.ios;
  delete common.android;
  return mergeProfiles(
    { credentialsSource: "remote", distribution: "store" },
    mergeProfiles(common, resolved.ios ?? {}),
  );
}

/**
 * Checks an effective iOS build profile. Each value must have its exact type:
 * eas-json reads `"true"` as `true` for booleans, so a boolean that may be
 * set must be literally `false`, or literally `true` for `autoIncrement`.
 */
export function checkIosBuild(profile) {
  const problems = [];
  const exactly = (name, value) => profile[name] === value || problems.push(`${name} must be ${JSON.stringify(value)}`);
  const offOrAbsent = (name) =>
    profile[name] === undefined || profile[name] === false || problems.push(`${name} must be absent or false`);
  const absent = (name) => profile[name] === undefined || problems.push(`${name} must be absent`);
  exactly("image", IMAGE);
  exactly("distribution", "store");
  exactly("environment", "production");
  exactly("credentialsSource", "remote");
  exactly("autoIncrement", true);
  for (const name of ["simulator", "developmentClient", "withoutCredentials"]) offOrAbsent(name);
  for (const name of ["enterpriseProvisioning", "config", "prebuildCommand", "scheme"]) absent(name);
  if (profile.buildConfiguration !== undefined && profile.buildConfiguration !== "Release")
    problems.push('buildConfiguration must be absent or "Release"');
  if (profile.env?.APP_VARIANT !== "production") problems.push('env.APP_VARIANT must be "production"');
  if (problems.length)
    fail(`The production iOS build must be a Release store build of the production variant: ${problems.join("; ")}.`);
}

/** The release settings eas.json must keep. Returns the pinned EAS CLI version. */
export function checkEasJson(easJson) {
  if (easJson.cli?.requireCommit !== true) fail("eas.json must require a committed tree.");
  checkIosBuild(effectiveIosProfile(easJson.build, "production"));
  if (!/^\d+$/.test(easJson.submit?.production?.ios?.ascAppId ?? ""))
    fail("eas.json must name the App Store Connect app for production submissions.");
  if (typeof easJson.cli.version !== "string") fail("eas.json must pin an exact EAS CLI version.");
  return easJson.cli.version;
}

/**
 * The production iOS profile as the pinned EAS CLI itself resolves it, with
 * eas-json's validation and type conversion, so the checks see what EAS builds.
 */
export async function pinnedIosProfile(easCliPackage, projectDir) {
  const { EasJsonAccessor, EasJsonUtils } = createRequire(easCliPackage)("@expo/eas-json");
  return EasJsonUtils.getBuildProfileAsync(EasJsonAccessor.fromProjectPath(projectDir), "ios", "production");
}

/**
 * The local build plugin must be the one this EAS CLI would fetch for
 * `eas build --local`: the package of that name, at the version of the
 * `@expo/eas-build-job` the CLI builds its jobs with.
 */
export function checkPluginVersion(plugin, jobVersion) {
  if (plugin?.name !== "eas-cli-local-build-plugin" || typeof jobVersion !== "string" || plugin.version !== jobVersion)
    fail("The local build plugin must be eas-cli-local-build-plugin at the EAS CLI's build job version.");
}

/**
 * Every build phase the pinned build job package defines must be one the
 * failure report knows, so a new EAS version can't add a phase the report
 * would leave unnamed.
 */
export function checkKnownBuildPhases(buildPhase) {
  const phases = Object.values(buildPhase ?? {});
  if (!phases.length || phases.some((phase) => !knownBuildPhases.has(phase)))
    fail("The EAS build job package names a build phase the failure report does not know; update knownBuildPhases.");
}

/** Checks the installed local build plugin against the pinned EAS CLI. */
export function checkLocalBuildPlugin(easCliPackage, pluginPackage) {
  const { version, BuildPhase } = createRequire(easCliPackage)("@expo/eas-build-job");
  checkPluginVersion(JSON.parse(readFileSync(pluginPackage, "utf8")), version);
  checkKnownBuildPhases(BuildPhase);
}

/**
 * The app config the build embeds in EXConstants.bundle: the production
 * variant, the production origin, and the OAuth issuer and client checked
 * against production before the build.
 */
export function checkEmbeddedConfig(config, { issuer, clientId }) {
  const extra = config?.extra;
  const oauth = extra?.oauth;
  if (
    extra?.variant !== "production" ||
    extra.fitnessOrigin !== FITNESS_ORIGIN ||
    oauth?.issuer !== issuer ||
    oauth.clientId !== clientId ||
    oauth.resource !== `${FITNESS_ORIGIN}/api/mcp` ||
    oauth.redirectUri !== `${bundleIds.production}://oauth` ||
    config.ios?.bundleIdentifier !== bundleIds.production
  )
    fail("The build's embedded app config is not the production app with the checked OAuth issuer and client.");
}

/**
 * Device code-signing entitlements: HealthKit and the App Group exactly, no
 * other capability, no debugging, and exactly the production application
 * identifier. Returns the HealthKit keys and the signing team.
 */
export function checkSignedEntitlements(entitlements) {
  const health = checkAppEntitlements(entitlements, "production");
  if (entitlements["get-task-allow"] !== undefined && entitlements["get-task-allow"] !== false)
    fail("A TestFlight build must not allow debugging.");
  const team = /^([A-Z0-9]{10})\./.exec(String(entitlements["application-identifier"] ?? ""))?.[1];
  if (!team) fail("The signed application identifier is not the production bundle ID.");
  return { health, team };
}

/**
 * The widget extension's signed entitlements: the App Group exactly, no
 * other capability, no debugging, and exactly the production extension
 * identifier under the app's team.
 */
export function checkSignedExtensionEntitlements(entitlements, team) {
  checkExtensionEntitlements(entitlements, "production");
  if (entitlements["get-task-allow"] !== undefined && entitlements["get-task-allow"] !== false)
    fail("A TestFlight build must not allow debugging.");
  if (entitlements["application-identifier"] !== `${team}.${extensionBundleId("production")}`)
    fail("The signed widget extension identifier is not the production extension bundle ID under the app's team.");
}

async function files(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    found.push(join(entry.parentPath, entry.name));
  }
  return found;
}

/** Checks what the signed .ipa at `archive` carries. */
async function checkArchive(archive, directory, oauth) {
  const extracted = join(directory, "extracted");
  tool("ditto", ["-x", "-k", archive, extracted], { timeout: 5 * MINUTE });
  const payload = join(extracted, "Payload");
  const apps = (await readdir(payload)).filter((name) => name.endsWith(".app"));
  if (apps.length !== 1) fail("The archive must hold exactly one app.");
  const bundle = join(payload, apps[0]);
  verifySignature(bundle);
  const signedEntitlements = (path) =>
    JSON.parse(
      tool("plutil", ["-convert", "json", "-o", "-", "-"], {
        input: tool("codesign", ["-d", "--entitlements", "-", "--xml", path]),
      }),
    );
  const { health, team } = checkSignedEntitlements(signedEntitlements(bundle));
  const plist = JSON.parse(tool("plutil", ["-convert", "json", "-o", "-", join(bundle, "Info.plist")]));
  checkInfoPlist(plist, "production");
  const binary = join(bundle, plist.CFBundleExecutable);
  const contents = (await files(bundle)).map((path) => relative(bundle, path));
  checkAppContents({ files: contents, code: (await readFile(binary)).toString("latin1") });
  const extension = join(bundle, "PlugIns/WorkoutActivityExtension.appex");
  checkSignedExtensionEntitlements(signedEntitlements(extension), team);
  checkExtensionInfoPlist(
    JSON.parse(tool("plutil", ["-convert", "json", "-o", "-", join(extension, "Info.plist")])),
    "production",
  );
  checkExtensionContents((await readFile(join(bundle, extensionBinary))).toString("latin1"));
  const watch = join(bundle, watchBundle);
  checkWatchInfoPlist(
    JSON.parse(tool("plutil", ["-convert", "json", "-o", "-", join(watch, "Info.plist")])),
    plist,
    "production",
  );
  checkSignedWatchEntitlements(signedEntitlements(watch), team);
  const configs = contents.filter((path) => path.endsWith("EXConstants.bundle/app.config"));
  if (configs.length !== 1) fail("The archive must embed exactly one app config.");
  checkEmbeddedConfig(JSON.parse(await readFile(join(bundle, configs[0]), "utf8")), oauth);
  return { health, version: plist.CFBundleShortVersionString, buildNumber: plist.CFBundleVersion };
}

/** The build hook prints this line after checking the runner's Xcode. */
export function checkXcodeLog(text) {
  if (typeof text !== "string" || !text.includes(`Verified Xcode ${XCODE}.`))
    fail(`The build output does not show the Xcode ${XCODE} check.`);
}

// eslint-disable-next-line no-control-regex -- matches the ANSI colour codes in command output.
const ansi = /\u001b\[[0-9;]*m/g;

/**
 * The build phases of @expo/eas-build-job 27.11.0, the only names the failure
 * report shows. check-profile requires the pinned package to define no others.
 */
export const knownBuildPhases = new Set([
  "UNKNOWN",
  "QUEUE",
  "SPIN_UP_BUILDER",
  "BUILDER_INFO",
  "READ_APP_CONFIG",
  "READ_EAS_JSON",
  "READ_PACKAGE_JSON",
  "RUN_EXPO_DOCTOR",
  "SET_UP_BUILD_ENVIRONMENT",
  "START_BUILD",
  "INSTALL_CUSTOM_TOOLS",
  "SSH_SESSION",
  "PREPARE_PROJECT",
  "RESTORE_CACHE",
  "INSTALL_DEPENDENCIES",
  "EAS_BUILD_INTERNAL",
  "PREBUILD",
  "PREPARE_CREDENTIALS",
  "CONFIGURE_ANDROID_VERSION",
  "CALCULATE_EXPO_UPDATES_RUNTIME_VERSION",
  "CONFIGURE_EXPO_UPDATES",
  "EAGER_BUNDLE",
  "SAVE_CACHE",
  "CACHE_STATS",
  "UPLOAD_ARTIFACTS",
  "UPLOAD_APPLICATION_ARCHIVE",
  "UPLOAD_EMBEDDED_BUNDLE",
  "UPLOAD_BUILD_ARTIFACTS",
  "PREPARE_ARTIFACTS",
  "CLEAN_UP_CREDENTIALS",
  "COMPLETE_BUILD",
  "FAIL_BUILD",
  "FIX_GRADLEW",
  "RUN_GRADLEW",
  "GRADLE_BUILD_PROFILE",
  "INSTALL_PODS",
  "CONFIGURE_XCODE_PROJECT",
  "RUN_FASTLANE",
  "PARSE_XCACTIVITYLOG",
  "PRE_INSTALL_HOOK",
  "POST_INSTALL_HOOK",
  "PRE_UPLOAD_ARTIFACTS_HOOK",
  "ON_BUILD_SUCCESS_HOOK",
  "ON_BUILD_ERROR_HOOK",
  "ON_BUILD_COMPLETE_HOOK",
  "ON_BUILD_CANCEL_HOOK",
  "DOWNLOAD_APPLICATION_ARCHIVE",
  "PARSE_CUSTOM_WORKFLOW_CONFIG",
  "CUSTOM",
  "COMPLETE_JOB",
]);

/**
 * The phases the iOS builder runs after a failure, to clean up and run the
 * error and completion hooks. They log after the phase that failed.
 */
export const afterFailurePhases = new Set([
  "CLEAN_UP_CREDENTIALS",
  "ON_BUILD_ERROR_HOOK",
  "ON_BUILD_COMPLETE_HOOK",
  "UPLOAD_BUILD_ARTIFACTS",
]);

/**
 * The build phase a failed local build stopped in, such as INSTALL_PODS. The
 * plugin starts each line with its phase in brackets, and a phase that fails
 * reports its error under its own name, as `Error: <message>` or, for an
 * unknown error, an empty message with the error's stack on the next line. A
 * blank line a tool prints, such as Fastlane during an export, has no stack
 * after it and reports nothing. The builder stops at the
 * phase that fails, so that is the last phase named before the cleanup
 * phases, when it reported an error. Otherwise a cleanup phase that reported
 * one failed; without any report, it is the last phase before cleanup. Only a
 * line that starts with a name in knownBuildPhases counts as a phase line, so
 * nothing else from the output can reach the log; null means the output names
 * no known phase.
 */
export function failedBuildPhase(text) {
  const lines = String(text)
    .split("\n")
    .map((line) => line.replace(ansi, "").replace(/\r$/, ""));
  const phaseLine = (line) => {
    const match = /^\[([A-Z][A-Z0-9_]{1,63})\] (.*)$/.exec(line ?? "");
    return match && knownBuildPhases.has(match[1]) ? match : null;
  };
  // The stack the plugin prints right after an unknown error's empty message.
  const stackStart = (line) => line !== undefined && !phaseLine(line) && /^([A-Za-z]*Error\b|\s+at )/.test(line);
  let main = null;
  let mainReported = false;
  let cleanupError = null;
  let any = null;
  for (const [index, line] of lines.entries()) {
    const match = phaseLine(line);
    if (!match) continue;
    const [, phase, message] = match;
    const reportsError = message.startsWith("Error: ") || (message.trim() === "" && stackStart(lines[index + 1]));
    any = phase;
    if (afterFailurePhases.has(phase)) {
      if (reportsError) cleanupError = phase;
    } else {
      if (phase !== main) mainReported = false;
      main = phase;
      if (reportsError) mainReported = true;
    }
  }
  return (mainReported ? main : null) ?? cleanupError ?? main ?? any;
}

/** At most this many builds of one commit are checked; `eas build:list` is asked for this many. */
export const buildListLimit = 50;

/**
 * The IDs of the commit's production iOS builds, from `eas build:list`.
 * Every listed build must be of that commit and profile, and a full page is
 * refused, since more builds could exist.
 */
export function commitBuildIds(builds, sha) {
  if (!Array.isArray(builds)) fail("EAS did not list the commit's builds.");
  if (builds.length >= buildListLimit) fail(`EAS lists ${buildListLimit} or more builds of ${sha}; check them in EAS.`);
  for (const build of builds)
    if (
      !isUuid(build?.id) ||
      build.gitCommitHash !== sha ||
      build.buildProfile !== "production" ||
      build.platform !== "IOS"
    )
      fail("EAS listed a build that is not a production iOS build of this commit.");
  return builds.map((build) => build.id);
}

/** A 200 reply's JSON body. A failure names `endpoint`, a fixed label, never the URL. */
async function getJsonOk(url, endpoint) {
  const reply = await getJson(url);
  if (reply.status !== 200) fail(`${endpoint} replied HTTP ${Number(reply.status)}.`);
  return reply.body;
}

/**
 * What a release reports when it finishes, each value checked: a known
 * status, and the version and build number in Apple's format. It is the only
 * build data a step logs or writes to the summary.
 */
export function summary(value) {
  const { status, version, buildNumber } = value ?? {};
  if (!releaseStatuses.has(status) || !isBundleVersion(version) || !isBundleVersion(buildNumber))
    fail("The build summary holds a value that is not a release status or an app version.");
  return { status, version, buildNumber };
}

/**
 * What the build must produce, from the job the EAS CLI hands the local
 * build plugin: a production store build of `sha` for iOS, with the build
 * number EAS assigned it and the app version from the app config.
 */
export function buildJobRecord(input, sha) {
  const { job, metadata } = input ?? {};
  if (
    job?.platform !== "ios" ||
    metadata?.buildProfile !== "production" ||
    metadata.distribution !== "store" ||
    metadata.gitCommitHash !== sha ||
    !job.secrets?.buildCredentials
  )
    fail("The local build job is not a production store build of the qualified commit.");
  const buildNumber = job.version?.buildNumber;
  const version = metadata.appVersion;
  if (!isBundleVersion(buildNumber) || metadata.appBuildVersion !== buildNumber || !isBundleVersion(version))
    fail("The local build job has a malformed version or build number.");
  return { sha, version, buildNumber };
}

/** A build job record read back from its file, checked again. */
export function buildJobRecordFromFile(record) {
  if (!SHA.test(record?.sha ?? "") || !isBundleVersion(record.version) || !isBundleVersion(record.buildNumber))
    fail("The build job record holds a value that is not a commit or an app version.");
  return { sha: record.sha, version: record.version, buildNumber: record.buildNumber };
}

/** The local build job from the plugin's input variable: base64 JSON, as the EAS CLI encodes it. */
export function decodeBuildJob(encoded) {
  try {
    return JSON.parse(Buffer.from(String(encoded), "base64").toString("utf8"));
  } catch {
    return fail("The local build job was not valid base64 JSON.");
  }
}

/**
 * Verifies the app's code signature, including nested code, before anything
 * inside it is trusted. codesign's output is discarded: a failure shows only
 * a fixed message.
 */
export function verifySignature(bundle, runTool = tool) {
  try {
    runTool("codesign", ["--verify", "--strict", "--deep", "--verbose=2", bundle], { timeout: 5 * MINUTE });
  } catch {
    fail("The app's code signature did not verify.");
  }
}

/**
 * The OAuth issuer and client that later workflow steps read from a private
 * file, from the production EAS environment, each checked to a strict pattern.
 */
export const oauthSettings = (envList) => checkOAuthSettings(parseEnvList(envList));

/** The OAuth issuer and client from the settings file, checked again. */
export function oauthFromFile(settings) {
  return checkOAuthSettings({
    FITNESS_OAUTH_ISSUER: settings?.issuer,
    FITNESS_OAUTH_CLIENT_ID: settings?.clientId,
  });
}

/** Production must name the OAuth issuer and client the archive was opened and verified with. */
export function checkSameOAuth(expected, current) {
  if (expected.issuer !== current.issuer || expected.clientId !== current.clientId)
    fail("Production now names another OAuth issuer or client than the archive was verified with.");
}

const readOAuthFile = async (found) =>
  oauthFromFile(await readResponse(required(found, "--oauth-file"), "The OAuth settings file"));

/**
 * The OAuth issuer and client from the admitting step's own shell
 * environment, which reads them from the settings file with `oauth-value`,
 * checked again. Admission sends them to Fitness and the issuer, so its
 * requests depend on no file this process reads.
 */
export function oauthFromEnvironment(environment = process.env) {
  return checkOAuthSettings({
    FITNESS_OAUTH_ISSUER: environment.RELEASE_OAUTH_ISSUER,
    FITNESS_OAUTH_CLIENT_ID: environment.RELEASE_OAUTH_CLIENT_ID,
  });
}

/**
 * The build's OAuth issuer and client, accepted by Fitness production and by
 * the issuer.
 */
export async function admit(oauth) {
  checkProtectedResource(
    await getJsonOk(
      `${FITNESS_ORIGIN}/.well-known/oauth-protected-resource`,
      "Fitness production's protected-resource metadata",
    ),
    oauth.issuer,
  );
  await readiness(oauth.clientId);
  const metadata = await getJsonOk(
    `${oauth.issuer}/.well-known/oauth-authorization-server`,
    "The OAuth issuer's metadata",
  );
  checkAuthorizationServer(metadata, oauth.issuer);
  await checkClientAtIssuer({
    authorizationEndpoint: metadata.authorization_endpoint,
    issuer: oauth.issuer,
    clientId: oauth.clientId,
    redirectUri: `${bundleIds.production}://oauth`,
    resource: `${FITNESS_ORIGIN}/api/mcp`,
  });
}

const isId = (value) => Number.isSafeInteger(value) && value > 0;

/** The qualifications of one release must name the same Quality run at the same attempt. */
export function checkSameQuality(initial, current) {
  const ids = ["qualityRunId", "qualityAttempt"];
  if (
    !ids.every((id) => isId(initial?.[id])) ||
    initial.sha !== current?.sha ||
    ids.some((id) => initial[id] !== current[id])
  )
    fail("Quality qualification changed during the release.");
}

/** The repository must have no .easignore, so the build's project archive holds exactly the commit. */
export function checkNoEasIgnore(root = repoRoot) {
  for (const path of [join(root, ".easignore"), join(root, "apps/fitness-ios/.easignore")])
    if (existsSync(path)) fail("The release checkout must not contain an .easignore file.");
}

/** The step that submits to TestFlight, by the name every release run gives it. */
export const submitStep = "Submit the build to TestFlight";

/**
 * Every job of the commit's release runs, from the GitHub API, must leave
 * the commit unsubmitted: no job but this one may have started the submit
 * step. GitHub marks a step that never ran as skipped; any other state,
 * finished or not, counts as submitted. This job must be among them, which
 * shows the list is this run's.
 */
export function checkNoEarlierSubmit(jobs, { runId, runAttempt }) {
  if (!Array.isArray(jobs)) fail("GitHub did not list the commit's release jobs.");
  let current = false;
  for (const job of jobs) {
    if (!isId(job?.run_id) || !isId(job.run_attempt) || !Array.isArray(job.steps))
      fail("GitHub listed a malformed release job.");
    if (job.run_id === runId && job.run_attempt === runAttempt) {
      current = true;
      continue;
    }
    if (job.steps.some((step) => step?.name === submitStep && step.conclusion !== "skipped"))
      fail(
        `Release run ${job.run_id} (attempt ${job.run_attempt}) already reached the TestFlight submission of this commit. Check it in EAS and App Store Connect.`,
      );
  }
  if (!current) fail("GitHub did not list this release job among the commit's release jobs.");
}

/** A GitHub API reply for `path`, with the workflow's read-only token. A failure names only `label`. */
async function githubJson(path, label) {
  if (!process.env.GH_TOKEN) fail("Pass GH_TOKEN to read the commit's release runs.");
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) fail(`GitHub replied HTTP ${Number(response.status)} for ${label}.`);
  try {
    return JSON.parse(await response.text());
  } catch {
    return fail(`GitHub returned an unreadable response for ${label}.`);
  }
}

/** One page of GitHub's list `field` from `reply`, which must hold every item. */
function wholePage(reply, field, label) {
  const items = reply?.[field];
  if (!Array.isArray(items) || !Number.isSafeInteger(reply.total_count))
    fail(`GitHub returned a malformed list of ${label}.`);
  if (reply.total_count > items.length) fail(`GitHub lists more ${label} than one page holds; check them in Actions.`);
  return items;
}

/** The jobs of every Deploy Fitness iOS run of `sha`, each attempt included. */
export async function releaseJobs(sha, api = githubJson) {
  const runs = wholePage(
    await api(`/repos/${REPOSITORY}/actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=100`, "release runs"),
    "workflow_runs",
    "release runs",
  );
  const jobs = [];
  for (const run of runs) {
    if (!isId(run?.id) || run.head_sha !== sha) fail("GitHub listed a release run of another commit.");
    jobs.push(
      ...wholePage(
        await api(`/repos/${REPOSITORY}/actions/runs/${run.id}/jobs?filter=all&per_page=100`, "release jobs"),
        "jobs",
        "release jobs",
      ),
    );
  }
  return jobs;
}

/** This run's ID and attempt, from the runner's environment. */
export function currentRun(environment = process.env) {
  const runId = Number(environment.GITHUB_RUN_ID);
  const runAttempt = Number(environment.GITHUB_RUN_ATTEMPT);
  if (
    !/^\d+$/.test(environment.GITHUB_RUN_ID ?? "") ||
    !/^\d+$/.test(environment.GITHUB_RUN_ATTEMPT ?? "") ||
    !isId(runId) ||
    !isId(runAttempt)
  )
    fail("Run check-no-earlier-submit in the release workflow, which sets GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT.");
  return { runId, runAttempt };
}

/**
 * The EAS GraphQL request for the submissions of each build, sent by curl in
 * a step with the Expo token. Each build is one aliased field, `b0`, `b1`...
 */
export function submissionsQuery(buildIds) {
  if (!Array.isArray(buildIds) || !buildIds.length || buildIds.length >= buildListLimit)
    fail("Pass between one and 49 EAS build IDs.");
  for (const id of buildIds) if (!isUuid(id)) fail("Pass EAS build IDs as UUIDs.");
  const names = buildIds.map((_, index) => `b${index}`);
  return {
    query: `query BuildSubmissions(${names.map((name) => `$${name}: ID!`).join(", ")}) { ${names
      .map((name) => `${name}: builds { byId(buildId: $${name}) { id submissions { id status } } }`)
      .join(" ")} }`,
    variables: Object.fromEntries(names.map((name, index) => [name, buildIds[index]])),
  };
}

/** Each build's submissions from the GraphQL reply, in the order asked. */
function submissionsOf(reply, buildIds) {
  if (reply?.errors?.length) fail("EAS could not list the builds' submissions.");
  return buildIds.map((id, index) => {
    const build = reply?.data?.[`b${index}`]?.byId;
    if (!build || build.id !== id || !Array.isArray(build.submissions))
      fail("EAS did not list the builds' submissions.");
    return build.submissions;
  });
}

/**
 * None of the builds may have a submission, whatever its status, so each
 * commit reaches App Store Connect at most once.
 */
export function checkNoSubmissions(reply, buildIds) {
  const submitted = submissionsOf(reply, buildIds)
    .map((submissions, index) => (submissions.length ? buildIds[index] : null))
    .filter(Boolean);
  if (submitted.length)
    fail(
      `This commit was already submitted, from EAS build ${submitted.join(", ")}. Check it in EAS and App Store Connect.`,
    );
}

/** The submission statuses EAS reports. */
const submissionStatuses = new Set(["AWAITING_BUILD", "IN_QUEUE", "IN_PROGRESS", "FINISHED", "ERRORED", "CANCELED"]);

/**
 * The ID of the submission `eas submit` made, from its captured output, which
 * prints the submission's page on expo.dev. Exactly one submission of this
 * project must appear there.
 */
export function submissionIdFrom(output, { owner, slug }) {
  const page = new RegExp(
    `https://expo\\.dev/accounts/${owner}/projects/${slug}/submissions/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-f-])`,
    "gi",
  );
  const ids = new Set([...String(output).replace(ansi, "").matchAll(page)].map((match) => match[1].toLowerCase()));
  if (ids.size !== 1) fail("The EAS submit output does not name exactly one submission of this project.");
  return [...ids][0];
}

/** The EAS GraphQL request for one submission, sent by curl in a step with the Expo token. */
export function submissionQuery(submissionId) {
  if (!isUuid(submissionId)) fail("Pass the EAS submission ID.");
  return {
    query: "query Submission($id: ID!) { submissions { byId(submissionId: $id) { id status platform app { id } } } }",
    variables: { id: submissionId },
  };
}

/** The submission this run made, as safe values: its ID and status, for this project's iOS app. */
export function submissionStatus(reply, submissionId, projectId) {
  if (reply?.errors?.length) fail("EAS could not read the submission.");
  const submission = reply?.data?.submissions?.byId;
  if (submission?.id !== submissionId || submission.platform !== "IOS" || submission.app?.id !== projectId)
    fail("EAS did not report this run's iOS submission.");
  if (!submissionStatuses.has(submission.status)) fail("EAS reported a malformed submission.");
  return { submissionId, status: submission.status };
}

/**
 * Checks the archive the local build wrote against the version and build
 * number its job named, and returns the build's safe summary.
 */
async function verifyArchive({ archive, expected, oauth, workDir }) {
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const artifact = await checkArchive(archive, workDir, oauth);
  if (!isBundleVersion(artifact.version) || !isBundleVersion(artifact.buildNumber))
    fail("The archive's version or build number is not in Apple's format.");
  if (artifact.buildNumber !== expected.buildNumber || artifact.version !== expected.version)
    fail("The archive's version or build number is not the one its build job named.");
  return summary({ status: "built", version: artifact.version, buildNumber: artifact.buildNumber });
}

/** The EAS CLI and local build plugin the workflow installs, from apps/fitness-ios/release-toolchain. */
export const toolchainPackages = ["eas-cli", "eas-cli-local-build-plugin"];
const npmRegistry = "https://registry.npmjs.org/";

/**
 * The release toolchain's package.json and package-lock.json, which `npm ci`
 * installs: exactly the EAS CLI and the local build plugin at eas.json's
 * version, with no scripts, and a lockfile that resolves every package from
 * the npm registry with a sha512 integrity hash. Packages bundled inside
 * another package's tarball carry no hash of their own; that tarball's hash
 * covers them. `overrides` may pin a transitive package to an exact version,
 * such as a security fix the EAS CLI has not taken yet, and every copy of
 * that package in the lockfile must be at it.
 */
export function checkReleaseToolchain(manifest, lock, version) {
  const expected = Object.fromEntries(toolchainPackages.map((name) => [name, version]));
  const same = (found) =>
    found !== null &&
    typeof found === "object" &&
    Object.keys(found).length === toolchainPackages.length &&
    toolchainPackages.every((name) => found[name] === version);
  const extraFields = ["devDependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "scripts"];
  if (manifest?.private !== true || !same(manifest.dependencies) || extraFields.some((field) => field in manifest))
    fail(
      `The release toolchain must depend on exactly ${Object.keys(expected).join(" and ")} at eas.json's EAS CLI version, with no scripts.`,
    );
  const overrides = manifest.overrides ?? {};
  if (
    overrides === null ||
    typeof overrides !== "object" ||
    Array.isArray(overrides) ||
    Object.entries(overrides).some(
      ([name, pinned]) =>
        toolchainPackages.includes(name) ||
        !/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name) ||
        typeof pinned !== "string" ||
        !/^\d+\.\d+\.\d+$/.test(pinned),
    )
  )
    fail("The release toolchain's overrides must pin other packages to exact versions.");
  const packages = lock?.packages;
  if (lock?.lockfileVersion !== 3 || !packages || !same(packages[""]?.dependencies))
    fail("The release toolchain lockfile must be an npm lockfile (version 3) of the toolchain's package.json.");
  for (const [name, pinned] of Object.entries(overrides)) {
    const copies = Object.entries(packages).filter(([path]) => path.endsWith(`node_modules/${name}`));
    if (copies.length === 0 || copies.some(([, entry]) => entry?.version !== pinned))
      fail(`The release toolchain lockfile must lock every copy of ${name} at its override, ${pinned}.`);
  }
  for (const name of toolchainPackages)
    if (packages[`node_modules/${name}`]?.version !== version)
      fail("The release toolchain lockfile must lock the EAS CLI and the local build plugin at eas.json's version.");
  for (const [path, entry] of Object.entries(packages)) {
    if (path === "") continue;
    if (!path.startsWith("node_modules/") || entry?.link)
      fail("The release toolchain lockfile holds a linked package.");
    if (entry.inBundle === true) continue;
    if (
      typeof entry.resolved !== "string" ||
      !entry.resolved.startsWith(npmRegistry) ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity ?? "")
    )
      fail("Every package in the release toolchain lockfile must come from the npm registry with a sha512 hash.");
  }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isSha256 = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/**
 * What the build job hands the submit job, as a job output: the commit, the
 * archive's SHA-256, the version and build number its build job named, the
 * Quality run the build qualified against and the previous TestFlight
 * release that qualification checked the pull requests since. Each value is
 * checked, and the keys are always in this order, since the sealed archive is
 * bound to this exact text.
 */
export function builtRelease(value) {
  const keys = ["sha", "archiveSha256", "version", "buildNumber", "qualityRunId", "qualityAttempt", "previousRelease"];
  if (
    value === null ||
    typeof value !== "object" ||
    Object.keys(value).length !== keys.length ||
    !SHA.test(value.sha ?? "") ||
    !isSha256(value.archiveSha256) ||
    !isBundleVersion(value.version) ||
    !isBundleVersion(value.buildNumber) ||
    !isId(value.qualityRunId) ||
    !isId(value.qualityAttempt) ||
    !SHA.test(value.previousRelease ?? "")
  )
    fail("The build job's release record holds a value that is not a commit, hash, app version or Quality run.");
  if (value.previousRelease === value.sha) fail("The previous release must be an earlier commit than the release.");
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

/** This run's ID, from the runner's environment. */
export function runIdFrom(environment = process.env) {
  const runId = environment.GITHUB_RUN_ID ?? "";
  if (!/^[1-9]\d{0,18}$/.test(runId)) fail("Run this in the release workflow, which sets GITHUB_RUN_ID.");
  return runId;
}

/**
 * The key that seals the archive between the build and submit jobs, derived
 * with HKDF-SHA256 from the Expo token both jobs receive, this run and the
 * commit. The build job derives it before the build and seals without the
 * token; the key opens only this run's archive and gives no way back to the
 * token. The artifact is readable by anyone who can read the repository's
 * Actions artifacts, so it holds only ciphertext.
 */
export function archiveKey(token, runId, sha) {
  if (typeof token !== "string" || token.length < 16) fail("Pass EXPO_TOKEN to derive the archive key.");
  return Buffer.from(hkdfSync("sha256", token, `fitness-ios-archive:${runId}`, `bent-fitness-ios:${sha}`, 32));
}

const ivLength = 12;
const tagLength = 16;
const keyLength = 32;

/**
 * The text the seal authenticates: the release record and the OAuth issuer
 * and client the build was admitted with. The pair stays out of the public
 * record; the submit job supplies the pair production names when it opens
 * the archive, so the archive opens only while production still names the
 * admitted pair.
 */
function sealedContext(release, oauth) {
  const { issuer, clientId } = oauthFromFile(oauth);
  return Buffer.from(`${JSON.stringify(builtRelease(release))}\n${JSON.stringify({ issuer, clientId })}`);
}

/** The archive sealed with AES-256-GCM: IV, tag, then ciphertext, bound to the record and the admitted OAuth pair. */
export function sealArchive(archive, release, oauth, key) {
  const iv = randomBytes(ivLength);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: tagLength });
  cipher.setAAD(sealedContext(release, oauth));
  const body = Buffer.concat([cipher.update(archive), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/**
 * The archive from its sealed file. It must open with this run's key, the
 * release record the build job sealed it with and the OAuth pair the build
 * was admitted with, and match the record's hash.
 */
export function openSealedArchive(sealed, release, oauth, key) {
  const record = builtRelease(release);
  const context = sealedContext(record, oauth);
  if (!Buffer.isBuffer(sealed) || sealed.length <= ivLength + tagLength)
    fail("The sealed archive is not one the build job sealed.");
  let archive;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, ivLength), { authTagLength: tagLength });
    decipher.setAuthTag(sealed.subarray(ivLength, ivLength + tagLength));
    decipher.setAAD(context);
    archive = Buffer.concat([decipher.update(sealed.subarray(ivLength + tagLength)), decipher.final()]);
  } catch {
    return fail(
      "The sealed archive did not open with this run's key, the build job's release record and the OAuth issuer and client production names now.",
    );
  }
  if (sha256(archive) !== record.archiveSha256) fail("The archive's SHA-256 is not the one the build job recorded.");
  return archive;
}

/** The archive key read back from its private file. */
async function readArchiveKey(path) {
  const key = await readFile(path);
  if (key.length !== keyLength) fail("The archive key file does not hold a key.");
  return key;
}

/** The previous release commit release-scope.mjs wrote: one full SHA on one line. */
async function readPreviousRelease(path) {
  const text = await readFile(path, "utf8");
  if (!/^[a-f0-9]{40}\n?$/.test(text)) fail("The previous release file does not hold a full commit SHA.");
  return text.trim();
}

/**
 * The variables the EAS CLI gives the local build plugin, saved by
 * local-build-plugin.sh so the plugin can run in a later step, after the EAS
 * CLI and its token have exited. The Expo token is never saved.
 */
export function buildHandoff(environment) {
  const env = Object.fromEntries(
    Object.entries(environment ?? {}).filter(([name, value]) => name !== "EXPO_TOKEN" && typeof value === "string"),
  );
  if (!env.EAS_LOCAL_BUILD_PLUGIN_INPUT) fail("The EAS CLI passed the local build plugin no job.");
  return { env };
}

/** The variables the EAS CLI sets for the plugin itself; the saved values replace the step's own. */
const pluginVariables = /^(EAS_LOCAL_BUILD_[A-Z_]+|__API_SERVER_URL)$/;

/**
 * The plugin's environment in the build step: the step's own variables, the
 * plugin's variables from the handoff, and every other saved variable the
 * step doesn't set, such as the production EAS environment the EAS CLI read.
 * The Expo token is never included.
 */
export function pluginEnvironment(handoff, current) {
  const saved = handoff?.env;
  if (saved === null || typeof saved !== "object" || typeof saved.EAS_LOCAL_BUILD_PLUGIN_INPUT !== "string")
    fail("The local build handoff holds no build job.");
  const env = { ...current };
  for (const [name, value] of Object.entries(saved))
    if (typeof value === "string" && (pluginVariables.test(name) || !(name in env))) env[name] = value;
  delete env.EXPO_TOKEN;
  return env;
}

/** The step summary: status, commit, version and build number. */
export function summaryMarkdown(result, sha) {
  const { status, version, buildNumber } = summary(result);
  return [
    "## bent Fitness iOS release",
    "",
    "| Status | Commit | Version | Build number |",
    "| --- | --- | --- | --- |",
    `| ${status} | \`${sha}\` | ${version} | ${buildNumber} |`,
    "",
  ].join("\n");
}

/** Reads `--name value` and `--flag` options for a subcommand. */
export function options(argv, { values = [], flags = [] }) {
  const found = {};
  for (let index = 0; index < argv.length; index++) {
    const name = argv[index];
    if (flags.includes(name)) found[name] = true;
    else if (values.includes(name) && argv[index + 1] !== undefined && !(name in found)) found[name] = argv[++index];
    else fail(`Unexpected argument ${name}.`);
  }
  return found;
}

/**
 * Reads a JSON file another step wrote, often a provider's reply. A parse
 * error would quote the input, which can hold signed URLs or emails, so it
 * becomes a fixed message naming only the file's role.
 */
export async function readResponse(path, role) {
  const text = await readFile(path, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    return fail(`${role} was not valid JSON.`);
  }
}
const readJson = (path) => readResponse(path, "The input file");
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });
const requireSha = (sha) => (SHA.test(sha ?? "") ? sha : fail("Pass the full 40-character commit SHA."));
const required = (found, name) => found[name] ?? fail(`Pass ${name}.`);

/** Every listed production build of the commit. */
async function buildIdsFrom(found) {
  return commitBuildIds(
    await readResponse(required(found, "--build-list"), "The EAS build list"),
    requireSha(found["--sha"]),
  );
}

/** Exactly one match of `pattern` in `source`, or a failure naming `what`. */
function single(source, pattern, what) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) fail(`app.config.ts and src/config/variants.ts must name the ${what} once, as a literal.`);
  return matches[0];
}

/**
 * The EAS project metadata, read as text from the committed config without
 * running it: the project ID, slug and owner from app.config.ts, and the
 * production name and bundle ID from src/config/variants.ts.
 */
export function appConfigMetadata(appConfigSource, variantsSource) {
  const projectId = projectIdFrom(appConfigSource);
  const slug = single(appConfigSource, /^ {2}slug: "([a-z0-9-]{1,64})",$/gm, "EAS slug")[1];
  const owner = single(appConfigSource, /^ {2}owner: "([a-z0-9-]{1,64})",$/gm, "EAS owner")[1];
  const production = single(
    variantsSource,
    /^ {2}production: \{\n {4}name: "([A-Za-z0-9 ]{1,30})",\n {4}bundleIdentifier: "([a-z0-9.]{1,100})",\n {2}\},$/gm,
    "production variant",
  );
  if (production[2] !== bundleIds.production) fail(`The production bundle ID must be ${bundleIds.production}.`);
  return { projectId, slug, owner, name: production[1], bundleIdentifier: production[2] };
}

/**
 * The directory the EAS steps that hold the Expo token run in, apart from
 * `eas build`: a package.json with no dependencies or scripts, so the EAS CLI
 * never runs the workspace's Expo CLI, a static app.json with no plugins,
 * and the checked eas.json. Nothing in it runs code.
 */
export function staticEasFiles({ projectId, slug, owner, name, bundleIdentifier }, easJson) {
  return {
    "package.json": { name: "fitness-ios-eas-static", version: "0.0.0", private: true },
    "app.json": { expo: { name, slug, owner, ios: { bundleIdentifier }, extra: { eas: { projectId } } } },
    "eas.json": easJson,
  };
}

/** Writes the static EAS directory, private, with exactly its three files. */
export async function writeStaticEasDir(directory, metadata, easJson) {
  if (existsSync(directory) && (await readdir(directory)).length)
    fail("The static EAS directory must be new or empty.");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const [name, value] of Object.entries(staticEasFiles(metadata, easJson)))
    await writeFile(join(directory, name), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
}

/** The pinned EAS CLI version, its locked release toolchain and the EAS project, from the committed config. */
export async function configSummary(root = repoRoot) {
  checkNoEasIgnore(root);
  const easJson = await readJson(join(root, "apps/fitness-ios/eas.json"));
  const easCliVersion = checkEasJson(easJson);
  if (!/^\d+\.\d+\.\d+$/.test(easCliVersion)) fail("eas.json must pin an exact EAS CLI version.");
  checkReleaseToolchain(
    await readJson(join(root, "apps/fitness-ios/release-toolchain/package.json")),
    await readJson(join(root, "apps/fitness-ios/release-toolchain/package-lock.json")),
    easCliVersion,
  );
  const metadata = appConfigMetadata(
    await readFile(join(root, "apps/fitness-ios/app.config.ts"), "utf8"),
    await readFile(join(root, "apps/fitness-ios/src/config/variants.ts"), "utf8"),
  );
  return { easCliVersion, projectId: metadata.projectId, metadata, easJson };
}

const commands = {
  async "check-config"(argv) {
    const found = options(argv, { values: ["--out", "--static-dir"] });
    const { easCliVersion, projectId, metadata, easJson } = await configSummary();
    if (found["--static-dir"]) await writeStaticEasDir(resolve(found["--static-dir"]), metadata, easJson);
    const config = { easCliVersion, projectId };
    if (found["--out"]) await writeJson(found["--out"], config);
    console.log(JSON.stringify(config));
  },
  async "check-profile"(argv) {
    const found = options(argv, { values: ["--eas-package", "--plugin-package"] });
    const easPackage = resolve(required(found, "--eas-package"));
    checkIosBuild(await pinnedIosProfile(easPackage, app));
    checkLocalBuildPlugin(easPackage, resolve(required(found, "--plugin-package")));
    console.log(
      "The production iOS profile is a Release store build of the production variant, and the local build plugin matches the EAS CLI.",
    );
  },
  async "oauth-env"(argv) {
    const found = options(argv, { values: ["--env-file", "--out"] });
    await writeJson(required(found, "--out"), oauthSettings(await readFile(required(found, "--env-file"), "utf8")));
    console.log("The production EAS environment names a well-formed OAuth issuer and client.");
  },
  async "oauth-value"(argv) {
    const found = options(argv, { values: ["--oauth-file", "--name"] });
    const name = ["issuer", "clientId"].includes(found["--name"])
      ? found["--name"]
      : fail("Pass --name issuer or clientId.");
    process.stdout.write(`${(await readOAuthFile(found))[name]}\n`);
  },
  async admit(argv) {
    const found = options(argv, { flags: ["--check-privacy"] });
    await admit(oauthFromEnvironment());
    if (found["--check-privacy"]) await privacyPage();
    console.log("Fitness production and the OAuth issuer accept the build's OAuth client.");
  },
  async "same-oauth"(argv) {
    const found = options(argv, { values: ["--expected", "--current"] });
    checkSameOAuth(
      await readOAuthFile({ "--oauth-file": required(found, "--expected") }),
      await readOAuthFile({ "--oauth-file": required(found, "--current") }),
    );
    console.log("Production still names the OAuth issuer and client the archive was verified with.");
  },
  async "same-quality"(argv) {
    const found = options(argv, { values: ["--initial", "--current"] });
    checkSameQuality(
      await readResponse(required(found, "--initial"), "The first release qualification"),
      await readResponse(required(found, "--current"), "The latest release qualification"),
    );
    console.log("The Quality run is unchanged.");
  },
  async "submissions-query"(argv) {
    const found = options(argv, { values: ["--build-list", "--sha", "--out"] });
    const ids = await buildIdsFrom(found);
    // No builds means nothing to ask: the lookup step sees an empty file and sends no request.
    await writeFile(required(found, "--out"), ids.length ? `${JSON.stringify(submissionsQuery(ids))}\n` : "", {
      mode: 0o600,
    });
  },
  async "check-no-submissions"(argv) {
    const found = options(argv, { values: ["--build-list", "--sha", "--file"] });
    const ids = await buildIdsFrom(found);
    if (ids.length)
      checkNoSubmissions(await readResponse(required(found, "--file"), "The EAS submissions response"), ids);
    console.log(
      ids.length ? `None of the ${ids.length} EAS builds checked has a submission.` : "EAS lists no build to check.",
    );
  },
  async "check-no-earlier-submit"(argv) {
    const found = options(argv, { values: ["--sha"] });
    const sha = requireSha(found["--sha"]);
    const run = currentRun();
    checkNoEarlierSubmit(await releaseJobs(sha), run);
    console.log("No earlier release run of this commit reached the TestFlight submission.");
  },
  async "build-phase"(argv) {
    const found = options(argv, { values: ["--log"] });
    const phase = failedBuildPhase(await readFile(required(found, "--log"), "utf8"));
    console.log(phase ? `The local build stopped in ${phase}.` : "The local build output names no known build phase.");
  },
  async "check-build-log"(argv) {
    const found = options(argv, { values: ["--log"] });
    checkXcodeLog(await readFile(required(found, "--log"), "utf8"));
    console.log(`The build output shows the Xcode ${XCODE} check.`);
  },
  async "archive-key"(argv) {
    const found = options(argv, { values: ["--sha", "--out"] });
    const key = archiveKey(process.env.EXPO_TOKEN, runIdFrom(), requireSha(found["--sha"]));
    await writeFile(required(found, "--out"), key, { mode: 0o600, flag: "wx" });
    console.log("Derived this run's archive key.");
  },
  async "run-build-plugin"(argv) {
    const found = options(argv, { values: ["--handoff", "--plugin"] });
    const path = required(found, "--handoff");
    const handoff = await readResponse(path, "The local build handoff");
    // The handoff holds the signing credentials; the plugin keeps them only in its environment.
    await rm(path, { force: true });
    const result = spawnSync(process.execPath, [resolve(required(found, "--plugin"))], {
      env: pluginEnvironment(handoff, process.env),
      stdio: "inherit",
    });
    if (result.status !== 0) fail(`The local build plugin failed (exit ${result.status ?? "signal"}).`);
  },
  async "seal-archive"(argv) {
    const found = options(argv, {
      values: [
        "--archive",
        "--expected",
        "--quality",
        "--previous",
        "--oauth-file",
        "--key-file",
        "--sha",
        "--out",
        "--github-output",
      ],
    });
    const sha = requireSha(found["--sha"]);
    const expected = buildJobRecordFromFile(await readResponse(required(found, "--expected"), "The build job record"));
    const quality = await readResponse(required(found, "--quality"), "The release qualification");
    if (expected.sha !== sha || quality?.sha !== sha)
      fail("The build job record and qualification must name the release commit.");
    const archive = await readFile(required(found, "--archive"));
    const release = builtRelease({
      sha,
      archiveSha256: sha256(archive),
      version: expected.version,
      buildNumber: expected.buildNumber,
      qualityRunId: quality.qualityRunId,
      qualityAttempt: quality.qualityAttempt,
      previousRelease: await readPreviousRelease(required(found, "--previous")),
    });
    const sealed = sealArchive(
      archive,
      release,
      await readOAuthFile(found),
      await readArchiveKey(required(found, "--key-file")),
    );
    const out = required(found, "--out");
    await mkdir(dirname(out), { recursive: true, mode: 0o700 });
    await writeFile(out, sealed, { mode: 0o600, flag: "wx" });
    await appendFile(required(found, "--github-output"), `release=${JSON.stringify(release)}\n`);
    console.log(
      `Sealed ${release.version} (${release.buildNumber}) for the submit job, SHA-256 ${release.archiveSha256}.`,
    );
  },
  async "open-archive"(argv) {
    const found = options(argv, {
      values: ["--sealed", "--sha", "--oauth-file", "--archive-out", "--expected-out", "--quality-out", "--previous"],
    });
    const sha = requireSha(found["--sha"]);
    let recorded;
    try {
      recorded = JSON.parse(process.env.BUILT_RELEASE ?? "");
    } catch {
      fail("The build job's release record was not valid JSON.");
    }
    const release = builtRelease(recorded);
    if (release.sha !== sha) fail("The build job's release record names another commit.");
    // The submit job finds the previous release itself; the build job's record must agree with it.
    if (release.previousRelease !== (await readPreviousRelease(required(found, "--previous"))))
      fail("The build qualified against another previous release than the one this job found.");
    const archive = openSealedArchive(
      await readFile(required(found, "--sealed")),
      release,
      await readOAuthFile(found),
      archiveKey(process.env.EXPO_TOKEN, runIdFrom(), sha),
    );
    const out = required(found, "--archive-out");
    await mkdir(dirname(out), { recursive: true, mode: 0o700 });
    await writeFile(out, archive, { mode: 0o600, flag: "wx" });
    await writeJson(required(found, "--expected-out"), {
      sha,
      version: release.version,
      buildNumber: release.buildNumber,
    });
    await writeJson(required(found, "--quality-out"), {
      sha,
      qualityRunId: release.qualityRunId,
      qualityAttempt: release.qualityAttempt,
    });
    console.log(`Opened ${release.version} (${release.buildNumber}), SHA-256 ${release.archiveSha256}.`);
  },
  async "record-build-job"(argv) {
    const found = options(argv, { values: ["--sha", "--out", "--handoff"] });
    const record = buildJobRecord(decodeBuildJob(process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT), requireSha(found["--sha"]));
    const handoff = buildHandoff(process.env);
    await writeFile(required(found, "--out"), `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
    await writeFile(required(found, "--handoff"), `${JSON.stringify(handoff)}\n`, { mode: 0o600, flag: "wx" });
    console.log(`The local build job builds ${record.version} (${record.buildNumber}) of the qualified commit.`);
  },
  async "verify-archive"(argv) {
    const found = options(argv, {
      values: ["--archive", "--expected", "--oauth-file", "--work-dir", "--out"],
    });
    const expected = buildJobRecordFromFile(await readResponse(required(found, "--expected"), "The build job record"));
    const result = await verifyArchive({
      archive: resolve(required(found, "--archive")),
      expected,
      oauth: await readOAuthFile(found),
      workDir: resolve(required(found, "--work-dir")),
    });
    await writeJson(required(found, "--out"), result);
    console.log(JSON.stringify(result));
  },
  async "submission-query"(argv) {
    const found = options(argv, { values: ["--submit-output", "--out"] });
    const { metadata } = await configSummary();
    const id = submissionIdFrom(await readFile(required(found, "--submit-output"), "utf8"), metadata);
    await writeFile(required(found, "--out"), `${JSON.stringify(submissionQuery(id))}\n`, { mode: 0o600 });
  },
  async "submission-status"(argv) {
    const found = options(argv, { values: ["--query", "--file"] });
    const { projectId } = await configSummary();
    const query = await readResponse(required(found, "--query"), "The submission lookup");
    const id = isUuid(query?.variables?.id) ? query.variables.id : fail("The submission lookup names no submission.");
    const { submissionId, status } = submissionStatus(
      await readResponse(required(found, "--file"), "The EAS submission response"),
      id,
      projectId,
    );
    console.log(`EAS submission ${submissionId}: ${status}.`);
    if (status !== "FINISHED") fail(`The submission is ${status}.`);
  },
  async summary(argv) {
    const found = options(argv, { values: ["--file", "--sha", "--status"] });
    // The stored summary is checked before the status is replaced, and again after.
    const stored = summary(await readResponse(required(found, "--file"), "The verified build summary"));
    const status = found["--status"] ?? stored.status;
    process.stdout.write(summaryMarkdown({ ...stored, status }, requireSha(found["--sha"])));
  },
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, ...argv] = process.argv.slice(2);
  try {
    const command = commands[name] ?? fail(`Run one of: ${Object.keys(commands).join(", ")}.`);
    await command(argv);
  } catch (error) {
    // Only this script's own messages are shown; anything else could quote a provider's reply.
    if (error instanceof ReleaseError) console.error(error.message);
    else {
      const code = /^E[A-Z]+$/.test(error?.code ?? "") ? ` (${error.code})` : "";
      console.error(`release-ios ${commands[name] ? name : "command"} failed unexpectedly${code}.`);
    }
    process.exitCode = 1;
  }
}
