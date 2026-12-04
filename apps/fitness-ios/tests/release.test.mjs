/* global Bun -- the Bun test runner provides it. */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

/** A file's permission bits and bytes, read through one descriptor so both describe the same file. */
function openedFile(path) {
  const fd = openSync(path, "r");
  try {
    return { mode: fstatSync(fd).mode & 0o777, bytes: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}
import {
  appGroup,
  checkAppContents,
  checkAppEntitlements,
  checkExtensionContents,
  checkExtensionEntitlements,
  checkExtensionInfoPlist,
  checkHealthEntitlements,
  checkInfoPlist,
  checkSignedWatchEntitlements,
  checkWatchInfoPlist,
  extensionBundleId,
  otoolSectionBytes,
} from "../scripts/artifact.mjs";
import { coverageArguments, swiftFilesFor } from "../scripts/codeql-coverage.mjs";
import { replayBuilds, replayScope } from "../scripts/native.mjs";
import {
  archiveKey,
  builtRelease,
  checkKnownBuildPhases,
  checkReleaseToolchain,
  knownBuildPhases,
  openSealedArchive,
  buildHandoff,
  pluginEnvironment,
  runIdFrom,
  sealArchive,
  toolchainPackages,
  isBundleVersion,
  isUuid,
  knownCode,
  oauthErrorCodes,
  readinessCodes,
  verifySignature,
  appConfigMetadata,
  staticEasFiles,
  writeStaticEasDir,
  checkNoSubmissions,
  submissionsQuery,
  oauthFromEnvironment,
  oauthFromFile,
  oauthSettings,
  appScope,
  checkAuthorizationServer,
  checkNoEasIgnore,
  checkSameOAuth,
  checkSameQuality,
  configSummary,
  options,
  summaryMarkdown,
  buildJobRecord,
  buildJobRecordFromFile,
  decodeBuildJob,
  checkLocalBuildPlugin,
  checkNoEarlierSubmit,
  checkPluginVersion,
  currentRun,
  failedBuildPhase,
  releaseJobs,
  submissionIdFrom,
  submissionQuery,
  submissionStatus,
  submitStep,
  carriesParameters,
  checkClientAtIssuer,
  checkIosBuild,
  commitBuildIds,
  checkEasJson,
  checkEmbeddedConfig,
  checkOAuthSettings,
  checkPrivacyPage,
  checkProtectedResource,
  checkReadiness,
  checkSignedEntitlements,
  checkSignedExtensionEntitlements,
  checkXcodeLog,
  effectiveIosProfile,
  parseEnvList,
  projectIdFrom,
  resolveProfile,
  signInPage,
  summary,
} from "../scripts/release-ios.mjs";

const { shareDescription, updateDescription } = createRequire(import.meta.url)("../modules/fitness-health/purpose.js");

const sha = "a".repeat(40);
const projectId = "50ba8677-0be0-45a5-ac8c-ceff89d65696";
const build = {
  id: "11111111-2222-4333-8444-555555555555",
  status: "FINISHED",
  platform: "IOS",
  buildProfile: "production",
  distribution: "STORE",
  isForIosSimulator: false,
  appIdentifier: "build.bent.fitness",
  gitCommitHash: sha,
  app: { id: projectId },
  artifacts: { applicationArchiveUrl: "https://example.invalid/app.ipa" },
};
const healthKit = {
  "com.apple.developer.healthkit": true,
  "com.apple.developer.healthkit.background-delivery": true,
};
const productionGroup = { "com.apple.security.application-groups": ["group.build.bent.fitness"] };

describe("committed release settings", () => {
  const easJson = JSON.parse(readFileSync(new URL("../eas.json", import.meta.url), "utf8"));
  const appConfig = readFileSync(new URL("../app.config.ts", import.meta.url), "utf8");

  test("eas.json builds the production variant for the store on the pinned image and names the app", () => {
    expect(checkEasJson(easJson)).toBe("27.11.0");
    expect(() => checkEasJson({ ...easJson, submit: {} })).toThrow("App Store Connect app");
    expect(() => checkEasJson({ ...easJson, cli: { ...easJson.cli, requireCommit: false } })).toThrow("committed");
    const other = structuredClone(easJson);
    other.build.base.ios.image = "latest";
    expect(() => checkEasJson(other)).toThrow("macos-tahoe-26.5-xcode-26.6");
  });

  test("the effective iOS build, with the production profile's ios settings applied, must be the store build", () => {
    const withIos = (ios, common = {}) => {
      const changed = structuredClone(easJson);
      changed.build.production = {
        ...changed.build.production,
        ...common,
        ios: { ...changed.build.production.ios, ...ios },
      };
      return changed;
    };
    expect(() => checkEasJson(withIos({}))).not.toThrow();
    expect(() => checkEasJson(withIos({ image: "latest" }))).toThrow("macos-tahoe-26.5-xcode-26.6");
    for (const ios of [
      { environment: "development" },
      { distribution: "internal" },
      { env: { APP_VARIANT: "development" } },
      { simulator: true },
      { developmentClient: true },
      { buildConfiguration: "Debug" },
      { autoIncrement: false },
      { credentialsSource: "local" },
      { withoutCredentials: true },
      { enterpriseProvisioning: "adhoc" },
      { scheme: "Other" },
      { prebuildCommand: "echo" },
      { config: "custom.yml" },
      // eas-json converts these strings to booleans, so they count as set.
      { simulator: "true" },
      { developmentClient: "true" },
      { withoutCredentials: "true" },
      { simulator: "false" },
      { autoIncrement: "true" },
      { autoIncrement: "buildNumber" },
      { buildConfiguration: "release" },
      { image: ["macos-tahoe-26.5-xcode-26.6"] },
    ])
      expect(() => checkEasJson(withIos(ios))).toThrow("Release store build");
    expect(() =>
      checkEasJson(withIos({ simulator: false, developmentClient: false, withoutCredentials: false })),
    ).not.toThrow();
    expect(() => checkIosBuild({ ...effectiveIosProfile(easJson.build, "production"), simulator: true })).toThrow(
      "simulator must be absent or false",
    );
    expect(() => checkEasJson(withIos({}, { autoIncrement: undefined }))).toThrow("Release store build");
    expect(() => checkEasJson(withIos({ buildConfiguration: "Release" }))).not.toThrow();
    // ios env merges with the common env, as in EAS.
    expect(effectiveIosProfile(withIos({ env: { EXTRA: "1" } }).build, "production").env).toEqual({
      APP_VARIANT: "production",
      EXTRA: "1",
    });
  });

  test("build profiles resolve through extends as eas-json merges them", () => {
    const profiles = {
      root: { node: "24", ios: { image: "a", resourceClass: "m" }, env: { A: "1" } },
      base: { extends: "root", ios: { image: "b" }, env: { B: "2" } },
      production: { extends: "base", distribution: "store", env: { A: "3" } },
      loop: { extends: "loop" },
    };
    expect(resolveProfile(profiles, "production")).toEqual({
      node: "24",
      distribution: "store",
      ios: { image: "b", resourceClass: "m" },
      env: { A: "3", B: "2" },
    });
    expect(effectiveIosProfile(profiles, "production")).toEqual({
      node: "24",
      distribution: "store",
      credentialsSource: "remote",
      image: "b",
      resourceClass: "m",
      env: { A: "3", B: "2" },
    });
    expect(() => resolveProfile(profiles, "loop")).toThrow("cycle");
    expect(() => resolveProfile(profiles, "missing")).toThrow('"missing"');
  });

  test("app.config.ts names the EAS project", () => {
    expect(projectIdFrom(appConfig)).toBe(projectId);
    expect(() => projectIdFrom("export default {}")).toThrow("EAS project ID");
  });

  test("the EAS build hook checks the runner's Xcode", () => {
    const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
    expect(scripts["eas-build-post-install"]).toBe("node scripts/native.mjs xcode 26.6");
    expect(() => checkXcodeLog("[POST_INSTALL_HOOK] Verified Xcode 26.5.\n")).toThrow("Xcode 26.6");
    expect(() => checkXcodeLog("...\n[POST_INSTALL_HOOK] Verified Xcode 26.6.\n")).not.toThrow();
    expect(() => checkXcodeLog(undefined)).toThrow("Xcode 26.6");
  });

  test("a failed build names only the phase it stopped in, in capitals", () => {
    const lines = (...rows) => `${rows.join("\n")}\n`;
    const start = [
      "[SETUP_WORKINGDIR] Preparing workingdir /runner/temp/eas-local",
      "\u001b[33m[INSTALL_DEPENDENCIES]\u001b[39m bun install --frozen-lockfile",
      "[INSTALL_DEPENDENCIES] Error: a dependency printed this and the phase still passed",
      "[PREPARE_CREDENTIALS] Using distribution certificate",
      "[INSTALL_PODS] Installing pods",
      "    at owner@example.invalid https://storage.example.invalid/?X-Amz-Signature=x",
    ];
    const cleanup = ["[CLEAN_UP_CREDENTIALS] Removing keychain", "[ON_BUILD_COMPLETE_HOOK] Running hook"];
    // The failed phase reports its error, then the cleanup phases log after it.
    expect(
      failedBuildPhase(
        lines(...start, "[INSTALL_PODS] Error: Compatible versions of some pods could not be resolved.", ...cleanup),
      ),
    ).toBe("INSTALL_PODS");
    // An unknown error is an empty message before the stack.
    expect(
      failedBuildPhase(lines(...start, "[RUN_FASTLANE] ", "Error: spawn fastlane ENOENT", "    at spawn", ...cleanup)),
    ).toBe("RUN_FASTLANE");
    // Cleanup that fails after the build passed names the cleanup phase.
    expect(
      failedBuildPhase(
        lines(
          ...start,
          "[RUN_FASTLANE] Archive succeeded",
          "[CLEAN_UP_CREDENTIALS] Error: The keychain could not be removed.",
        ),
      ),
    ).toBe("CLEAN_UP_CREDENTIALS");
    // A phase that failed while cleanup failed too still names the phase that failed first.
    expect(
      failedBuildPhase(
        lines(
          ...start,
          "[INSTALL_PODS] Error: pods",
          "[CLEAN_UP_CREDENTIALS] Error: The keychain could not be removed.",
        ),
      ),
    ).toBe("INSTALL_PODS");
    // A blank line Fastlane prints during a successful export is no error report.
    expect(
      failedBuildPhase(
        lines(
          ...start,
          "[RUN_FASTLANE] ** EXPORT SUCCEEDED **",
          "[RUN_FASTLANE] ",
          "[RUN_FASTLANE] Successfully exported and signed the ipa file",
          "[CLEAN_UP_CREDENTIALS] Error: The keychain could not be removed.",
        ),
      ),
    ).toBe("CLEAN_UP_CREDENTIALS");
    expect(failedBuildPhase(lines(...start, "[RUN_FASTLANE] ", "[RUN_FASTLANE] done", ...cleanup))).toBe(
      "RUN_FASTLANE",
    );
    expect(failedBuildPhase(lines(...start, "[RUN_FASTLANE] ", "    at Object.<anonymous> (fastlane.js:1:1)"))).toBe(
      "RUN_FASTLANE",
    );
    // Without a report, the last phase before cleanup.
    expect(failedBuildPhase(lines(...start, ...cleanup))).toBe("INSTALL_PODS");
    expect(failedBuildPhase(lines("[CLEAN_UP_CREDENTIALS] Removing keychain"))).toBe("CLEAN_UP_CREDENTIALS");
    expect(failedBuildPhase("plain output\n[Run fastlane] custom step\n[lowercase] x\n")).toBeNull();
    expect(failedBuildPhase(`[${"A".repeat(65)}] too long`)).toBeNull();
    // Only known EAS build phases count: any other name in capitals is build output, and never shown.
    expect(failedBuildPhase(lines(...start, "[OWNER_EXAMPLE_INVALID] Error: a tool printed this"))).toBe(
      "INSTALL_PODS",
    );
    expect(failedBuildPhase(lines(...start, "[INSTALL_PODS] ", "[SECRET_TOKEN_VALUE] Error: x", ...cleanup))).toBe(
      "INSTALL_PODS",
    );
    expect(failedBuildPhase(lines("[SECRET_TOKEN_VALUE] Error: x", "[BABEL] Note: y"))).toBeNull();
    expect(knownBuildPhases.has("INSTALL_PODS")).toBe(true);
    expect(knownBuildPhases.has("SECRET_TOKEN_VALUE")).toBe(false);
  });

  test("the failure report shows a known phase or a fixed message, and nothing else from the log", () => {
    const script = new URL("../scripts/release-ios.mjs", import.meta.url).pathname;
    const root = mkdtempSync(join(tmpdir(), "release-phase-"));
    try {
      const report = (text) => {
        const log = join(root, "eas-build.log");
        writeFileSync(log, text);
        return spawnSync(process.execPath, [script, "build-phase", "--log", log], { encoding: "utf8" });
      };
      const known = report("[INSTALL_PODS] Installing pods\n[INSTALL_PODS] Error: owner@example.invalid\n");
      expect(known.status).toBe(0);
      expect(known.stdout).toBe("The local build stopped in INSTALL_PODS.\n");
      for (const text of ["[OWNER_EXAMPLE_INVALID] Error: x\n", "[SK_LIVE_SECRET_123] \nError: y\n", "plain\n"]) {
        const unknown = report(text);
        expect(unknown.status).toBe(0);
        expect(unknown.stdout).toBe("The local build output names no known build phase.\n");
        expect(unknown.stderr).toBe("");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the failure report knows every phase the pinned build job package defines", () => {
    expect(() => checkKnownBuildPhases({ INSTALL_PODS: "INSTALL_PODS", RUN_FASTLANE: "RUN_FASTLANE" })).not.toThrow();
    expect(() => checkKnownBuildPhases(Object.fromEntries([...knownBuildPhases].map((p) => [p, p])))).not.toThrow();
    for (const phases of [{ INSTALL_PODS: "INSTALL_PODS", NEW_PHASE: "NEW_PHASE" }, {}, undefined])
      expect(() => checkKnownBuildPhases(phases)).toThrow("update knownBuildPhases");
  });

  test("the local build plugin is the one this EAS CLI would fetch", () => {
    const plugin = { name: "eas-cli-local-build-plugin", version: "27.11.0" };
    expect(() => checkPluginVersion(plugin, "27.11.0")).not.toThrow();
    for (const [found, version] of [
      [{ ...plugin, version: "27.10.0" }, "27.11.0"],
      [{ ...plugin, name: "eas-cli-local-build-plugin-fork" }, "27.11.0"],
      [plugin, undefined],
      [null, "27.11.0"],
    ])
      expect(() => checkPluginVersion(found, version)).toThrow(
        "eas-cli-local-build-plugin at the EAS CLI's build job version",
      );
    // The job version comes from the EAS CLI's own @expo/eas-build-job, as `eas build --local` reads it.
    const root = mkdtempSync(join(tmpdir(), "release-plugin-"));
    try {
      const pluginPackage = join(root, "plugin.json");
      writeFileSync(pluginPackage, JSON.stringify(plugin));
      /** An EAS CLI install whose @expo/eas-build-job reports `version`; returns its package.json. */
      const cliWithJob = (name, version, phases = { INSTALL_PODS: "INSTALL_PODS" }) => {
        const cli = join(root, name, "node_modules/eas-cli");
        const job = join(root, name, "node_modules/@expo/eas-build-job");
        mkdirSync(cli, { recursive: true });
        mkdirSync(job, { recursive: true });
        writeFileSync(join(cli, "package.json"), JSON.stringify({ name: "eas-cli", version: "27.11.0" }));
        writeFileSync(join(job, "package.json"), JSON.stringify({ name: "@expo/eas-build-job", main: "index.js" }));
        writeFileSync(
          join(job, "index.js"),
          `exports.version = ${JSON.stringify(version)}; exports.BuildPhase = ${JSON.stringify(phases)};`,
        );
        return join(cli, "package.json");
      };
      expect(() => checkLocalBuildPlugin(cliWithJob("same", "27.11.0"), pluginPackage)).not.toThrow();
      expect(() => checkLocalBuildPlugin(cliWithJob("newer", "27.12.0"), pluginPackage)).toThrow("build job version");
      expect(() =>
        checkLocalBuildPlugin(cliWithJob("phases", "27.11.0", { NEW_PHASE: "NEW_PHASE" }), pluginPackage),
      ).toThrow("update knownBuildPhases");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("release admission", () => {
  test("the commit's builds come from the EAS build list, all of this commit and profile", () => {
    expect(commitBuildIds([], sha)).toEqual([]);
    expect(commitBuildIds([build, { ...build, id: "22222222-2222-4333-8444-555555555555" }], sha)).toEqual([
      build.id,
      "22222222-2222-4333-8444-555555555555",
    ]);
    for (const change of [
      { gitCommitHash: "b".repeat(40) },
      { buildProfile: "preview" },
      { platform: "ANDROID" },
      { id: "x" },
    ])
      expect(() => commitBuildIds([{ ...build, ...change }], sha)).toThrow("not a production iOS build of this commit");
    expect(() =>
      commitBuildIds(
        Array.from({ length: 50 }, () => build),
        sha,
      ),
    ).toThrow("50 or more builds");
    expect(() => commitBuildIds({}, sha)).toThrow("did not list");
  });

  test("Fitness production must accept the build's OAuth client, and show that it checks clients", () => {
    const enabled = { status: 200, body: { enrollment: "enabled" } };
    const refused = { status: 403, body: { code: "client_not_allowed" } };
    expect(() => checkReadiness(enabled, refused)).not.toThrow();
    // A stale client in the EAS environment.
    expect(() => checkReadiness(refused, refused)).toThrow("client_not_allowed");
    expect(() => checkReadiness({ status: 503, body: { code: "enrollment_unavailable" } }, refused)).toThrow(
      "enrollment_unavailable",
    );
    // A deployment that ignores clientId accepts any client.
    expect(() => checkReadiness(enabled, enabled)).toThrow("does not check OAuth client IDs");
  });

  test("Fitness production names the build's issuer as its only authorization server", () => {
    const metadata = {
      resource: "https://fitness.bent.build/api/mcp",
      authorization_servers: ["https://clerk.example.com"],
    };
    expect(() => checkProtectedResource(metadata, "https://clerk.example.com")).not.toThrow();
    expect(() => checkProtectedResource(metadata, "https://clerk.other.example.com")).toThrow("another OAuth issuer");
    expect(() =>
      checkProtectedResource(
        { ...metadata, authorization_servers: [...metadata.authorization_servers, "x"] },
        "https://clerk.example.com",
      ),
    ).toThrow("another OAuth issuer");
    expect(() => checkProtectedResource({ ...metadata, resource: "x" }, "https://clerk.example.com")).toThrow(
      "another resource",
    );
  });

  test("the privacy policy must be served", () => {
    expect(() => checkPrivacyPage(200, "<h1>bent Fitness privacy</h1>")).not.toThrow();
    expect(() => checkPrivacyPage(200, "Account services need setup.")).toThrow("/privacy");
    expect(() => checkPrivacyPage(404, "")).toThrow("HTTP 404");
  });

  describe("Clerk's authorization flow", () => {
    const issuer = "https://clerk.example.com";
    const accounts = "https://accounts.example.com";
    const redirectUri = "build.bent.fitness://oauth";
    const request = {
      authorizationEndpoint: `${issuer}/oauth/authorize`,
      issuer,
      clientId: "client123",
      redirectUri,
      resource: "https://fitness.bent.build/api/mcp",
    };
    const signIn = (back) => `${accounts}/sign-in?redirect_url=${encodeURIComponent(back)}`;
    const redirect = (location, status = 302) => new Response(null, { status, headers: { location } });
    /** Clerk's replies as its development instance gives them; each step can be replaced. */
    const clerk = ({ environment, first, second } = {}) => {
      const seen = [];
      const fetchImpl = async (url, init) => {
        const target = new URL(url);
        seen.push({ url: target, redirect: init.redirect });
        if (target.pathname === "/v1/environment")
          return environment ?? Response.json({ display_config: { sign_in_url: `${accounts}/sign-in` } });
        if (target.pathname === "/oauth/authorize")
          return first
            ? first(target)
            : redirect(signIn(`${issuer}/oauth/authorize-with-immediate-redirect?${target.searchParams}`));
        return second ? second(target) : redirect(signIn(`${accounts}/oauth-consent?${target.searchParams}`));
      };
      return { seen, fetchImpl };
    };

    test("accepts a known client whose request reaches the consent page unchanged", async () => {
      const known = clerk();
      await checkClientAtIssuer(request, known.fetchImpl);
      expect(known.seen.map((call) => call.url.pathname)).toEqual([
        "/v1/environment",
        "/oauth/authorize",
        "/oauth/authorize-with-immediate-redirect",
      ]);
      expect(known.seen.every((call) => call.redirect === "manual")).toBe(true);
      const first = known.seen[1].url.searchParams;
      expect(Object.fromEntries([...first].filter(([key]) => !["state", "code_challenge"].includes(key)))).toEqual({
        response_type: "code",
        client_id: "client123",
        redirect_uri: redirectUri,
        scope: "openid offline_access fitness:read fitness:write fitness:health:enroll",
        resource: "https://fitness.bent.build/api/mcp",
        code_challenge_method: "S256",
      });
      expect(first.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(first.get("state")).toMatch(/^[A-Za-z0-9_-]{22}$/);
    });

    test("accepts the production flow that continues on the issuer before sign-in", async () => {
      const direct = clerk({
        first: (target) => redirect(`${issuer}/oauth/authorize/continue?${target.searchParams}`),
      });
      await checkClientAtIssuer(request, direct.fetchImpl);
      expect(direct.seen.map((call) => call.url.pathname)).toEqual([
        "/v1/environment",
        "/oauth/authorize",
        "/oauth/authorize/continue",
      ]);
      const unknown = clerk({
        first: (target) => redirect(`${issuer}/oauth/authorize/continue?${target.searchParams}`),
        second: () => Response.json({ error: "invalid_client" }, { status: 401 }),
      });
      await expect(checkClientAtIssuer(request, unknown.fetchImpl)).rejects.toThrow("HTTP 401, invalid_client");
      const changed = clerk({
        first: (target) => {
          target.searchParams.set("scope", "openid");
          return redirect(`${issuer}/oauth/authorize/continue?${target.searchParams}`);
        },
      });
      await expect(checkClientAtIssuer(request, changed.fetchImpl)).rejects.toThrow("changed authorization parameters");
      const elsewhere = clerk({
        first: (target) =>
          redirect(`https://clerk.example.com.evil.example/oauth/authorize/continue?${target.searchParams}`),
      });
      await expect(checkClientAtIssuer(request, elsewhere.fetchImpl)).rejects.toThrow(
        "another page than the instance's sign-in",
      );
      const fragment = clerk({
        first: (target) => redirect(`${issuer}/oauth/authorize/continue?${target.searchParams}#`),
      });
      await expect(checkClientAtIssuer(request, fragment.fetchImpl)).rejects.toThrow(
        "changed authorization parameters",
      );
    });

    test("refuses the replies Clerk gives a client it does not accept", async () => {
      const unknown = clerk({ second: () => Response.json({ error: "invalid_client" }, { status: 401 }) });
      await expect(checkClientAtIssuer(request, unknown.fetchImpl)).rejects.toThrow("HTTP 401, invalid_client");
      const wrongRedirect = clerk({ second: () => Response.json({ error: "invalid_request" }, { status: 400 }) });
      await expect(checkClientAtIssuer(request, wrongRedirect.fetchImpl)).rejects.toThrow("invalid_request");
      const scope = clerk({ second: () => redirect(`${redirectUri}/?error=invalid_scope`, 303) });
      await expect(checkClientAtIssuer(request, scope.fetchImpl)).rejects.toThrow("invalid_scope");
    });

    test("refuses a first step that goes anywhere but the issuer's own check", async () => {
      // An HTTPS help page.
      const help = clerk({ first: () => redirect("https://help.example.com/oauth") });
      await expect(checkClientAtIssuer(request, help.fetchImpl)).rejects.toThrow("instance's sign-in");
      // The sign-in page returning to another issuer path or origin.
      for (const back of [
        (target) => `${issuer}/oauth/other?${target.searchParams}`,
        (target) =>
          `https://clerk.example.com.evil.example/oauth/authorize-with-immediate-redirect?${target.searchParams}`,
        (target) => `${accounts}/oauth-consent?${target.searchParams}`,
      ]) {
        const elsewhere = clerk({ first: (target) => redirect(signIn(back(target))) });
        await expect(checkClientAtIssuer(request, elsewhere.fetchImpl)).rejects.toThrow("returning to");
      }
      // A sign-in page on a look-alike host.
      const lookalike = clerk({
        first: (target) =>
          redirect(
            `https://accounts.example.com.evil.example/sign-in?redirect_url=${encodeURIComponent(`${issuer}/oauth/authorize-with-immediate-redirect?${target.searchParams}`)}`,
          ),
      });
      await expect(checkClientAtIssuer(request, lookalike.fetchImpl)).rejects.toThrow("instance's sign-in");
    });

    test("refuses a second step that ends at a generic sign-in page", async () => {
      for (const back of [`${accounts}/sign-in`, `${accounts}/default-redirect`, `${issuer}/oauth-consent`])
        await expect(
          checkClientAtIssuer(
            request,
            clerk({ second: (target) => redirect(signIn(`${back}?${target.searchParams}`)) }).fetchImpl,
          ),
        ).rejects.toThrow("returning to");
      // The sign-in page with no return, or with other parameters.
      await expect(
        checkClientAtIssuer(request, clerk({ second: () => redirect(`${accounts}/sign-in`) }).fetchImpl),
      ).rejects.toThrow("instance's sign-in");
      await expect(
        checkClientAtIssuer(
          request,
          clerk({
            second: (target) => redirect(`${signIn(`${accounts}/oauth-consent?${target.searchParams}`)}&after=x`),
          }).fetchImpl,
        ),
      ).rejects.toThrow("instance's sign-in");
    });

    test("refuses a continuation whose authorization parameters changed", async () => {
      const change = (target, name, value) => {
        const changed = new URLSearchParams(target.searchParams);
        if (value === undefined) changed.delete(name);
        else changed.set(name, value);
        return changed;
      };
      for (const [name, value] of [
        ["client_id", "other_client"],
        ["redirect_uri", "build.bent.fitness.dev://oauth"],
        ["scope", "openid"],
        ["state", "other"],
        ["resource", undefined],
      ]) {
        const second = clerk({
          second: (target) => redirect(signIn(`${accounts}/oauth-consent?${change(target, name, value)}`)),
        });
        await expect(checkClientAtIssuer(request, second.fetchImpl)).rejects.toThrow(
          "changed authorization parameters",
        );
        const first = clerk({
          first: (target) =>
            redirect(signIn(`${issuer}/oauth/authorize-with-immediate-redirect?${change(target, name, value)}`)),
        });
        await expect(checkClientAtIssuer(request, first.fetchImpl)).rejects.toThrow("changed authorization parameters");
      }
      const extra = clerk({
        second: (target) => redirect(signIn(`${accounts}/oauth-consent?${target.searchParams}&client_id=other`)),
      });
      await expect(checkClientAtIssuer(request, extra.fetchImpl)).rejects.toThrow("changed authorization parameters");
    });

    test("accepts only the five redirect statuses", async () => {
      for (const status of [301, 302, 303, 307, 308])
        await checkClientAtIssuer(
          request,
          clerk({ second: (target) => redirect(signIn(`${accounts}/oauth-consent?${target.searchParams}`), status) })
            .fetchImpl,
        );
      for (const status of [300, 304, 305, 306, 200])
        await expect(
          checkClientAtIssuer(
            request,
            clerk({
              first: (target) =>
                new Response(null, {
                  status,
                  headers: {
                    location: signIn(`${issuer}/oauth/authorize-with-immediate-redirect?${target.searchParams}`),
                  },
                }),
            }).fetchImpl,
          ),
        ).rejects.toThrow(`HTTP ${status}`);
    });

    test("refuses sign-in and continuation URLs with a fragment, user information or another port", async () => {
      const continuation = (target) => `${issuer}/oauth/authorize-with-immediate-redirect?${target.searchParams}`;
      for (const page of [
        "https://accounts.example.com/sign-in#x",
        "https://user@accounts.example.com/sign-in",
        "https://user:secret@accounts.example.com/sign-in",
        "https://accounts.example.com:8443/sign-in",
      ]) {
        const first = clerk({
          first: (target) =>
            redirect(
              `${page.split("#")[0]}?redirect_url=${encodeURIComponent(continuation(target))}${page.includes("#") ? "#x" : ""}`,
            ),
        });
        await expect(checkClientAtIssuer(request, first.fetchImpl)).rejects.toThrow("instance's sign-in");
      }
      for (const back of [
        (target) => `${continuation(target)}#fragment`,
        (target) => continuation(target).replace("https://", "https://user@"),
        (target) => continuation(target).replace("https://clerk.example.com", "https://clerk.example.com:8443"),
      ]) {
        const first = clerk({ first: (target) => redirect(signIn(back(target))) });
        await expect(checkClientAtIssuer(request, first.fetchImpl)).rejects.toThrow("returning to");
      }
      const consent = clerk({
        second: (target) => redirect(signIn(`${accounts}/oauth-consent?${target.searchParams}#done`)),
      });
      await expect(checkClientAtIssuer(request, consent.fetchImpl)).rejects.toThrow("returning to");
      for (const url of ["https://user@accounts.example.com/sign-in", "https://accounts.example.com:444/sign-in"])
        expect(() => signInPage({ display_config: { sign_in_url: url } })).toThrow("sign-in page");
    });

    test("refuses a bare trailing # anywhere in the flow", async () => {
      const continuation = (target) => `${issuer}/oauth/authorize-with-immediate-redirect?${target.searchParams}`;
      const consent = (target) => `${accounts}/oauth-consent?${target.searchParams}`;
      // The configured sign-in URL.
      expect(() => signInPage({ display_config: { sign_in_url: "https://accounts.example.com/sign-in#" } })).toThrow(
        "sign-in page",
      );
      const configured = clerk({
        environment: Response.json({ display_config: { sign_in_url: "https://accounts.example.com/sign-in#" } }),
      });
      await expect(checkClientAtIssuer(request, configured.fetchImpl)).rejects.toThrow("sign-in page");
      // The first and second sign-in redirects.
      const firstRedirect = clerk({ first: (target) => redirect(`${signIn(continuation(target))}#`) });
      await expect(checkClientAtIssuer(request, firstRedirect.fetchImpl)).rejects.toThrow("instance's sign-in");
      const secondRedirect = clerk({ second: (target) => redirect(`${signIn(consent(target))}#`) });
      await expect(checkClientAtIssuer(request, secondRedirect.fetchImpl)).rejects.toThrow("instance's sign-in");
      // The first and second return URLs.
      const firstReturn = clerk({ first: (target) => redirect(signIn(`${continuation(target)}#`)) });
      await expect(checkClientAtIssuer(request, firstReturn.fetchImpl)).rejects.toThrow("returning to");
      const secondReturn = clerk({ second: (target) => redirect(signIn(`${consent(target)}#`)) });
      await expect(checkClientAtIssuer(request, secondReturn.fetchImpl)).rejects.toThrow("returning to");
      // Without the "#", the same flow passes.
      await checkClientAtIssuer(request, clerk().fetchImpl);
    });

    test("takes the accounts host only from the instance's own sign-in URL", async () => {
      expect(signInPage({ display_config: { sign_in_url: "https://accounts.example.com/sign-in" } }).origin).toBe(
        accounts,
      );
      for (const url of [
        "http://accounts.example.com/sign-in",
        "https://accounts.example.com/login",
        "https://accounts.example.com/sign-in?x=1",
        "not a url",
        undefined,
      ])
        expect(() => signInPage({ display_config: { sign_in_url: url } })).toThrow("sign-in page");
      const unavailable = clerk({ environment: new Response("{}", { status: 404 }) });
      await expect(checkClientAtIssuer(request, unavailable.fetchImpl)).rejects.toThrow("environment replied HTTP 404");
      await expect(
        checkClientAtIssuer(
          { ...request, authorizationEndpoint: "https://other.example.com/oauth/authorize" },
          clerk().fetchImpl,
        ),
      ).rejects.toThrow("its own /oauth/authorize");
    });

    test("compares the eight authorization parameters exactly", () => {
      const expected = new URLSearchParams({
        client_id: "c",
        redirect_uri: "r",
        scope: "s",
        resource: "x",
        state: "t",
        code_challenge: "h",
        code_challenge_method: "S256",
        response_type: "code",
      });
      expect(carriesParameters(new URL(`https://a.example/?${expected}`), expected)).toBe(true);
      expect(carriesParameters(new URL(`https://a.example/?${expected}&state=t`), expected)).toBe(false);
      expect(carriesParameters(new URL(`https://a.example/?${expected}&prompt=none`), expected)).toBe(false);
    });
  });

  test("the release prints only its status, version and build number", () => {
    expect(
      summary({
        sha,
        status: "submitted",
        buildId: build.id,
        version: "1.0.0",
        buildNumber: "7",
        oauthClientId: "c",
        quality: {},
      }),
    ).toEqual({ status: "submitted", version: "1.0.0", buildNumber: "7" });
  });

  test("the production EAS environment carries the OAuth issuer and client", () => {
    const variables = parseEnvList(
      "\nEnvironment: production\n\u001b[1mFITNESS_OAUTH_ISSUER\u001b[22m=https://clerk.example.com/\nFITNESS_OAUTH_CLIENT_ID=client123\n",
    );
    expect(checkOAuthSettings(variables)).toEqual({ issuer: "https://clerk.example.com", clientId: "client123" });
    expect(() => checkOAuthSettings({ FITNESS_OAUTH_ISSUER: "https://clerk.example.com" })).toThrow(
      "FITNESS_OAUTH_CLIENT_ID",
    );
    expect(() =>
      checkOAuthSettings({ FITNESS_OAUTH_ISSUER: "http://clerk.example.com", FITNESS_OAUTH_CLIENT_ID: "c" }),
    ).toThrow("HTTPS");
  });

  test("the issuer must offer every scope the app requests, with PKCE S256", () => {
    const metadata = {
      issuer: "https://clerk.example.com",
      scopes_supported: ["openid", "offline_access", "fitness:read", "fitness:write", "fitness:health:enroll"],
      code_challenge_methods_supported: ["S256"],
    };
    expect(() => checkAuthorizationServer(metadata, "https://clerk.example.com")).not.toThrow();
    expect(() =>
      checkAuthorizationServer({ ...metadata, scopes_supported: ["openid"] }, "https://clerk.example.com"),
    ).toThrow("offline_access");
    expect(() =>
      checkAuthorizationServer(
        { ...metadata, scopes_supported: metadata.scopes_supported.filter((s) => s !== "fitness:write") },
        "https://clerk.example.com",
      ),
    ).toThrow("fitness:write");
    expect(() => checkAuthorizationServer(metadata, "https://other.example.com")).toThrow("another issuer");
  });
});

describe("the built app", () => {
  test("the archive must carry the version and build number its build job names", () => {
    const input = {
      job: { platform: "ios", version: { buildNumber: "14" }, secrets: { buildCredentials: {} } },
      metadata: {
        buildProfile: "production",
        distribution: "store",
        gitCommitHash: sha,
        appVersion: "1.0.0",
        appBuildVersion: "14",
      },
    };
    expect(buildJobRecord(input, sha)).toEqual({ sha, version: "1.0.0", buildNumber: "14" });
    for (const change of [
      { job: { ...input.job, platform: "android" } },
      { job: { ...input.job, secrets: {} } },
      { metadata: { ...input.metadata, buildProfile: "development" } },
      { metadata: { ...input.metadata, distribution: "internal" } },
      { metadata: { ...input.metadata, gitCommitHash: "b".repeat(40) } },
    ])
      expect(() => buildJobRecord({ ...input, ...change }, sha)).toThrow(
        "not a production store build of the qualified commit",
      );
    for (const change of [
      { job: { ...input.job, version: { buildNumber: 14 } } },
      { job: { ...input.job, version: {} } },
      { metadata: { ...input.metadata, appBuildVersion: "13" } },
      { metadata: { ...input.metadata, appVersion: "1.0.0 | x" } },
    ])
      expect(() => buildJobRecord({ ...input, ...change }, sha)).toThrow("malformed version or build number");
    expect(() => buildJobRecord(undefined, sha)).toThrow("not a production store build");
    // The EAS CLI hands the job over as base64 JSON.
    expect(decodeBuildJob(Buffer.from(JSON.stringify(input)).toString("base64"))).toEqual(input);
    expect(() => decodeBuildJob("not base64 json")).toThrow("not valid base64 JSON");
    expect(() => decodeBuildJob(undefined)).toThrow("not valid base64 JSON");
    // Read back from its file, the record is checked again.
    expect(buildJobRecordFromFile({ sha, version: "1.0.0", buildNumber: "14", extra: "x" })).toEqual({
      sha,
      version: "1.0.0",
      buildNumber: "14",
    });
    for (const record of [
      { sha: "abc", version: "1.0.0", buildNumber: "14" },
      { sha, version: "<b>", buildNumber: "14" },
      null,
    ])
      expect(() => buildJobRecordFromFile(record)).toThrow("not a commit or an app version");
  });

  test("the build embeds the production app config with the checked OAuth issuer and client", () => {
    const oauth = { issuer: "https://clerk.example.com", clientId: "client123" };
    const embedded = {
      ios: { bundleIdentifier: "build.bent.fitness" },
      extra: {
        variant: "production",
        fitnessOrigin: "https://fitness.bent.build",
        oauth: {
          ...oauth,
          redirectUri: "build.bent.fitness://oauth",
          resource: "https://fitness.bent.build/api/mcp",
          scopes: ["openid", "offline_access", "fitness:read", "fitness:write", "fitness:health:enroll"],
        },
      },
    };
    expect(() => checkEmbeddedConfig(embedded, oauth)).not.toThrow();
    for (const change of [
      { clientId: "client_stale" },
      { issuer: "https://clerk.other.example.com" },
      { redirectUri: "build.bent.fitness.dev://oauth" },
    ])
      expect(() =>
        checkEmbeddedConfig(
          { ...embedded, extra: { ...embedded.extra, oauth: { ...embedded.extra.oauth, ...change } } },
          oauth,
        ),
      ).toThrow("embedded app config");
    expect(() =>
      checkEmbeddedConfig({ ...embedded, extra: { ...embedded.extra, variant: "development" } }, oauth),
    ).toThrow("embedded app config");
  });

  test("the signed app has exactly the HealthKit entitlements and the App Group, and no debugging", () => {
    const signed = {
      ...healthKit,
      ...productionGroup,
      "application-identifier": "TEAM123456.build.bent.fitness",
      "com.apple.developer.team-identifier": "TEAM123456",
      "keychain-access-groups": ["TEAM123456.*"],
      "beta-reports-active": true,
      "get-task-allow": false,
    };
    expect(checkSignedEntitlements(signed)).toEqual({ health: Object.keys(healthKit), team: "TEAM123456" });
    const withoutDebugFlag = { ...signed };
    delete withoutDebugFlag["get-task-allow"];
    expect(checkSignedEntitlements(withoutDebugFlag).team).toBe("TEAM123456");
    for (const debug of [true, "false", 0, null])
      expect(() => checkSignedEntitlements({ ...signed, "get-task-allow": debug })).toThrow(/debugging|get-task-allow/);
    for (const identifier of [
      "TEAM123456.build.bent.fitness.dev",
      "TEAM123456.other.build.bent.fitness",
      "TEAM123456.build.bent.fitnessXdev",
      "SHORT.build.bent.fitness",
      "build.bent.fitness",
    ])
      expect(() => checkSignedEntitlements({ ...signed, "application-identifier": identifier })).toThrow(
        "application identifier",
      );
    const withoutIdentifier = { ...signed };
    delete withoutIdentifier["application-identifier"];
    expect(() => checkSignedEntitlements(withoutIdentifier)).toThrow("production bundle ID");
    expect(() => checkSignedEntitlements({ ...signed, "com.apple.developer.team-identifier": "OTHER12345" })).toThrow(
      "team identifier",
    );
    // Any capability beyond HealthKit and the App Group is refused.
    for (const extra of [
      { "aps-environment": "production" },
      { "com.apple.developer.associated-domains": ["applinks:fitness.bent.build"] },
      { "com.apple.security.application-groups.extra": true },
    ])
      expect(() => checkSignedEntitlements({ ...signed, ...extra })).toThrow("unexpected entitlements");
    expect(() =>
      checkHealthEntitlements({ ...healthKit, "com.apple.developer.healthkit.access": ["health-records"] }),
    ).toThrow("Unexpected HealthKit");
    const withoutGroup = { ...signed };
    delete withoutGroup["com.apple.security.application-groups"];
    expect(() => checkSignedEntitlements(withoutGroup)).toThrow("exactly the App Group group.build.bent.fitness");
    for (const groups of [
      ["group.build.bent.fitness.dev"],
      ["group.build.bent.fitness", "group.other"],
      [],
      "group.build.bent.fitness",
    ])
      expect(() => checkSignedEntitlements({ ...signed, "com.apple.security.application-groups": groups })).toThrow(
        "exactly the App Group",
      );
  });

  test("the App Group is the variant's bundle ID after group.", () => {
    expect(appGroup("production")).toBe("group.build.bent.fitness");
    expect(appGroup("development")).toBe("group.build.bent.fitness.dev");
    // A Simulator build carries a placeholder team in its application identifier.
    const development = {
      ...healthKit,
      "com.apple.security.application-groups": ["group.build.bent.fitness.dev"],
      "application-identifier": "FAKETEAMID.build.bent.fitness.dev",
    };
    expect(checkAppEntitlements(development, "development")).toEqual(Object.keys(healthKit));
    expect(() => checkAppEntitlements(development, "production")).toThrow("exactly the App Group");
    expect(() =>
      checkAppEntitlements(
        { ...development, "application-identifier": "FAKETEAMID.build.bent.fitness" },
        "development",
      ),
    ).toThrow("application identifier");
    expect(() => checkAppEntitlements({ ...development, "get-task-allow": "yes" }, "development")).toThrow("Boolean");
  });

  test("the signed widget extension has exactly the App Group under the app's team, no HealthKit and no debugging", () => {
    const signed = {
      ...productionGroup,
      "application-identifier": "TEAM123456.build.bent.fitness.workout-activity",
      "com.apple.developer.team-identifier": "TEAM123456",
      "keychain-access-groups": ["TEAM123456.*"],
      "beta-reports-active": true,
      "get-task-allow": false,
    };
    expect(() => checkSignedExtensionEntitlements(signed, "TEAM123456")).not.toThrow();
    for (const debug of [true, "false", 1])
      expect(() => checkSignedExtensionEntitlements({ ...signed, "get-task-allow": debug }, "TEAM123456")).toThrow(
        /debugging|get-task-allow/,
      );
    expect(() => checkSignedExtensionEntitlements(signed, "OTHER12345")).toThrow("under the app's team");
    for (const identifier of [
      "TEAM123456.build.bent.fitness.dev.workout-activity",
      "TEAM123456.other.build.bent.fitness.workout-activity",
      "TEAM123456.build.bent.fitness",
    ])
      expect(() =>
        checkSignedExtensionEntitlements({ ...signed, "application-identifier": identifier }, "TEAM123456"),
      ).toThrow("application identifier");
    const withoutIdentifier = { ...signed };
    delete withoutIdentifier["application-identifier"];
    expect(() => checkSignedExtensionEntitlements(withoutIdentifier, "TEAM123456")).toThrow("extension bundle ID");
    expect(() => checkSignedExtensionEntitlements({ ...signed, ...healthKit }, "TEAM123456")).toThrow(
      "must not have HealthKit",
    );
    expect(() =>
      checkSignedExtensionEntitlements({ ...signed, "aps-environment": "production" }, "TEAM123456"),
    ).toThrow("unexpected entitlements");
    expect(() =>
      checkSignedExtensionEntitlements(
        { ...signed, "com.apple.security.application-groups": ["group.build.bent.fitness.dev"] },
        "TEAM123456",
      ),
    ).toThrow("widget extension must have exactly the App Group");
    expect(() => checkExtensionEntitlements({}, "development")).toThrow("group.build.bent.fitness.dev");
    expect(() => checkExtensionContents("WorkoutActivityWidget TodayWidget")).not.toThrow();
    expect(() => checkExtensionContents("WorkoutActivityWidget")).toThrow("Today widget");
    expect(() => checkExtensionContents("TodayWidget")).toThrow("Live Activity");
  });

  test("the widget extension's Info.plist names its bundle ID and the App Group the widget reads", () => {
    const plist = {
      CFBundleIdentifier: "build.bent.fitness.workout-activity",
      FitnessAppGroup: "group.build.bent.fitness",
    };
    expect(extensionBundleId("production")).toBe("build.bent.fitness.workout-activity");
    expect(extensionBundleId("development")).toBe("build.bent.fitness.dev.workout-activity");
    expect(() => checkExtensionInfoPlist(plist, "production")).not.toThrow();
    expect(() =>
      checkExtensionInfoPlist(
        {
          CFBundleIdentifier: "build.bent.fitness.dev.workout-activity",
          FitnessAppGroup: "group.build.bent.fitness.dev",
        },
        "development",
      ),
    ).not.toThrow();
    expect(() => checkExtensionInfoPlist({ ...plist, CFBundleIdentifier: "build.bent.fitness" }, "production")).toThrow(
      "widget extension bundle ID",
    );
    expect(() =>
      checkExtensionInfoPlist({ ...plist, FitnessAppGroup: "group.build.bent.fitness.dev" }, "production"),
    ).toThrow("FitnessAppGroup");
    const withoutGroup = { ...plist };
    delete withoutGroup.FitnessAppGroup;
    expect(() => checkExtensionInfoPlist(withoutGroup, "production")).toThrow("FitnessAppGroup");
  });

  test("reads a Simulator binary's entitlements section from either slice", () => {
    const text = "<?xml version";
    const bytes = [...Buffer.from(text)];
    // x86_64: one byte per token.
    const x86 = `000000010049c6df\t${bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ")} \n`;
    // arm64: little-endian 32-bit words, the last one shorter.
    const words = [];
    for (let i = 0; i < bytes.length; i += 4)
      words.push(
        bytes
          .slice(i, i + 4)
          .reverse()
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(""),
      );
    const arm = `000000010049247f\t${words.join(" ")} \n`;
    expect(Buffer.from(otoolSectionBytes(x86)).toString()).toBe(text);
    expect(Buffer.from(otoolSectionBytes(arm)).toString()).toBe(text);
    expect(otoolSectionBytes("bentFitness:\nContents of (__TEXT,__entitlements) section\n")).toEqual([]);
  });

  test("the Info.plist reads Health data only, and the seeder stays out", () => {
    const plist = {
      CFBundleIdentifier: "build.bent.fitness",
      NSHealthShareUsageDescription: shareDescription,
      NSHealthUpdateUsageDescription: updateDescription,
      NSSupportsLiveActivities: true,
      UIBackgroundModes: ["audio"],
      FitnessAppGroup: "group.build.bent.fitness",
    };
    expect(() => checkInfoPlist(plist, "production")).not.toThrow();
    expect(() => checkInfoPlist({ ...plist, FitnessAppGroup: "group.build.bent.fitness.dev" }, "production")).toThrow(
      "FitnessAppGroup",
    );
    expect(() => checkInfoPlist({ ...plist, NSHealthUpdateUsageDescription: "Saves workouts." }, "production")).toThrow(
      "doesn't write",
    );
    const withoutUpdate = { ...plist };
    delete withoutUpdate.NSHealthUpdateUsageDescription;
    expect(() => checkInfoPlist(withoutUpdate, "production")).toThrow("doesn't write");
    expect(() => checkInfoPlist({ ...plist, NSHealthShareUsageDescription: "Reads." }, "production")).toThrow(
      "read purpose",
    );
    expect(() =>
      checkInfoPlist({ ...plist, NSAppTransportSecurity: { NSAllowsLocalNetworking: true } }, "production"),
    ).toThrow("local networking");
    expect(() => checkInfoPlist({ ...plist, NSSupportsLiveActivities: false }, "production")).toThrow("Live");
    const extension = "PlugIns/WorkoutActivityExtension.appex/WorkoutActivityExtension";
    const code =
      "FitnessHealthModule FitnessChartsModule WorkoutActivityModule WorkoutRemindersModule WorkoutWidgetModule WorkoutWatchModule";
    const watch = "Watch/FitnessWatch.app/FitnessWatch";
    expect(() => checkAppContents({ files: ["Info.plist", extension, watch], code })).not.toThrow();
    expect(() =>
      checkAppContents({ files: [extension, watch].map((part) => `/tmp/derived/bentFitness.app/${part}`), code }),
    ).not.toThrow();
    expect(() => checkAppContents({ files: [extension], code })).toThrow("Watch app is not embedded");
    expect(() => checkAppContents({ files: ["HealthSeed.bundle", extension], code })).toThrow("seeder");
    expect(() => checkAppContents({ files: [extension], code: "" })).toThrow("fitness-health module is not linked");
    expect(() => checkAppContents({ files: [extension], code: "FitnessHealthModule WorkoutActivityModule" })).toThrow(
      "fitness-charts module is not linked",
    );
    expect(() => checkAppContents({ files: [extension], code: "FitnessChartsModule WorkoutActivityModule" })).toThrow(
      "fitness-health module is not linked",
    );
    expect(() => checkAppContents({ files: [extension], code: "FitnessHealthModule FitnessChartsModule" })).toThrow(
      "workout-activity module is not linked",
    );
    expect(() =>
      checkAppContents({ files: [extension], code: "FitnessHealthModule FitnessChartsModule WorkoutActivityModule" }),
    ).toThrow("workout reminders module is not linked");
    expect(() =>
      checkAppContents({
        files: [extension],
        code: "FitnessHealthModule FitnessChartsModule WorkoutActivityModule WorkoutRemindersModule",
      }),
    ).toThrow("widget snapshot module is not linked");
    expect(() => checkAppContents({ files: ["Info.plist"], code })).toThrow("Live Activity extension");
    expect(() => checkAppContents({ files: [`Other${extension}`], code })).toThrow("Live Activity extension");
  });
});

test("the signed companion matches the iPhone app and has HealthKit", () => {
  const companion = {
    CFBundleIdentifier: "build.bent.fitness",
    CFBundleShortVersionString: "1.0.0",
    CFBundleVersion: "42",
  };
  const watch = {
    ...companion,
    CFBundleIdentifier: "build.bent.fitness.watchkitapp",
    CFBundleExecutable: "FitnessWatch",
    WKApplication: true,
    WKBackgroundModes: ["workout-processing"],
    UIBackgroundModes: ["audio", "location"],
    NSHealthShareUsageDescription: "Read running distance.",
    NSHealthUpdateUsageDescription: "Save recorded runs.",
    NSLocationWhenInUseUsageDescription: "Record an outdoor run route.",
    NSMotionUsageDescription: "Measure elevation during a run.",
    WKCompanionAppBundleIdentifier: companion.CFBundleIdentifier,
    WKSupportsLiveActivityLaunchAttributeTypes: [],
  };
  expect(() => checkWatchInfoPlist(watch, companion, "production")).not.toThrow();
  expect(() =>
    checkWatchInfoPlist({ ...watch, WKSupportsLiveActivityLaunchAttributeTypes: undefined }, companion, "production"),
  ).toThrow("Live Activities");
  expect(() =>
    checkWatchInfoPlist({ ...watch, WKSupportsLiveActivityLaunchAttributeTypes: ["Other"] }, companion, "production"),
  ).toThrow("Live Activities");
  expect(() => checkWatchInfoPlist({ ...watch, UIBackgroundModes: [] }, companion, "production")).toThrow(
    "Audio background mode",
  );
  expect(() => checkWatchInfoPlist({ ...watch, UIBackgroundModes: ["audio"] }, companion, "production")).toThrow(
    "background location",
  );
  expect(() => checkWatchInfoPlist({ ...watch, NSMotionUsageDescription: undefined }, companion, "production")).toThrow(
    "motion purpose string",
  );
  expect(() => checkWatchInfoPlist({ ...watch, CFBundleVersion: "1" }, companion, "production")).toThrow(
    "same version",
  );
  expect(() =>
    checkWatchInfoPlist({ ...watch, WKCompanionAppBundleIdentifier: "other" }, companion, "production"),
  ).toThrow("companion");
  const entitlements = {
    "application-identifier": "ABCDEFGHIJ.build.bent.fitness.watchkitapp",
    "com.apple.developer.healthkit": true,
    "com.apple.developer.weatherkit": true,
  };
  expect(() => checkSignedWatchEntitlements(entitlements, "ABCDEFGHIJ")).not.toThrow();
  expect(() =>
    checkSignedWatchEntitlements({ ...entitlements, "com.apple.developer.weatherkit": undefined }, "ABCDEFGHIJ"),
  ).toThrow("WeatherKit");
  expect(() => checkSignedWatchEntitlements(entitlements, "ZZZZZZZZZZ")).toThrow("team");
  expect(() => checkSignedWatchEntitlements({ ...entitlements, "get-task-allow": true }, "ABCDEFGHIJ")).toThrow(
    "release",
  );
});

describe("the Deploy Fitness iOS workflow", () => {
  const source = readFileSync(new URL("../../../.github/workflows/deploy-fitness-ios.yml", import.meta.url), "utf8");
  const workflow = Bun.YAML.parse(source);
  const buildJob = workflow.jobs.build;
  const submitJob = workflow.jobs.submit;
  // Both jobs' steps in the order a release runs them: the submit job starts after the build job.
  const steps = [...buildJob.steps, ...submitJob.steps];
  const jobOf = (step) => (buildJob.steps.includes(step) ? "build" : "submit");
  const runsEas = (step) => /eas-cli\/bin\/run/.test(step.run ?? "");
  const callsExpo = (step) => /https:\/\/api\.expo\.dev\/graphql/.test(step.run ?? "");
  const derivesKey = (step) => /release-ios\.mjs (archive-key|open-archive) /.test(step.run ?? "");
  const text = (step) => `${step.name ?? ""} ${step.uses ?? ""} ${step.run ?? ""}`;
  /** The release-wide position of the first step matching `pattern`, in `job` when given. */
  const index = (pattern, job) => {
    const offset = job === "submit" ? buildJob.steps.length : 0;
    const found = (job ? workflow.jobs[job].steps : steps).findIndex((step) => pattern.test(text(step)));
    expect(found).toBeGreaterThanOrEqual(0);
    return found + offset;
  };
  const cleanupOf = (job) => workflow.jobs[job].steps.at(-1);

  test("runs only when dispatched on main in this repository, one release at a time", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual(["sha", "previous_release"]);
    expect(workflow.on.workflow_dispatch.inputs.sha).toMatchObject({ required: true, type: "string" });
    expect(workflow.on.workflow_dispatch.inputs.previous_release).toMatchObject({
      required: false,
      default: "",
      type: "string",
    });
    expect(workflow.concurrency).toEqual({ group: "fitness-ios-production", "cancel-in-progress": false });
    expect(Object.keys(workflow.jobs)).toEqual(["build", "submit"]);
    expect(submitJob.needs).toBe("build");
    for (const job of [buildJob, submitJob]) {
      for (const guard of [
        "github.repository == 'bentbrain/bent-mono'",
        "github.ref == 'refs/heads/main'",
        "github.event_name == 'workflow_dispatch'",
      ])
        expect(job.if).toContain(guard);
      // Each job waits for the owner's approval of the production environment.
      expect(job.environment).toEqual({ name: "fitness-ios-production" });
      expect(job["runs-on"]).toBe("macos-26");
    }
    expect(buildJob["timeout-minutes"]).toBeLessThanOrEqual(210);
    expect(submitJob["timeout-minutes"]).toBeLessThanOrEqual(120);
    // Every run builds from the checkout. Only the failed build's phase report and the cleanups run conditionally.
    const report = steps[index(/build-phase --log/)];
    expect(report.if).toBe("failure() && (steps.prepare.outcome == 'failure' || steps.build.outcome == 'failure')");
    expect(steps[index(/ build --local --profile production/)].id).toBe("prepare");
    expect(steps[index(/run-build-plugin/)].id).toBe("build");
    for (const job of [buildJob, submitJob])
      for (const step of job.steps.slice(0, -1)) if (step !== report) expect(step.if).toBeUndefined();
    expect(source).not.toMatch(/build_id|BUILD_ID|build:view|inputs\.build_id|--id "/);
  });

  test("grants read permissions only", () => {
    expect(Object.values(workflow.permissions).every((level) => level === "read")).toBe(true);
    for (const job of [buildJob, submitJob]) expect(job.permissions).toBeUndefined();
  });

  test("keeps the Expo token to the steps that talk to EAS or derive the archive key", () => {
    expect(workflow.env).toBeUndefined();
    for (const job of [buildJob, submitJob]) expect(job.env).toEqual({ RELEASE_SHA: "${{ github.sha }}" });
    const withToken = steps.filter((step) => step.env?.EXPO_TOKEN !== undefined);
    expect(withToken.map((step) => [jobOf(step), step.name])).toEqual([
      ["build", "Derive the archive key"],
      ["build", "Read the production EAS environment"],
      ["build", "List EAS builds of the commit"],
      ["build", "List submissions of the commit's builds"],
      ["build", "Prepare the build with the EAS CLI"],
      ["submit", "Read the production EAS environment"],
      ["submit", "Open the sealed archive"],
      ["submit", "List EAS builds of the commit again"],
      ["submit", "List submissions of the commit's builds again"],
      ["submit", "Read the production EAS environment again"],
      ["submit", "Submit the build to TestFlight"],
      ["submit", "Read the submission's status"],
    ]);
    for (const step of steps) {
      expect(Boolean(step.env?.EXPO_TOKEN)).toBe(runsEas(step) || callsExpo(step) || derivesKey(step));
      if (step.env?.EXPO_TOKEN) {
        expect(step.env.EXPO_TOKEN).toBe("${{ secrets.EXPO_TOKEN }}");
        expect(step["timeout-minutes"]).toBeGreaterThan(0);
        // These steps run the EAS CLI, curl or the key derivation, and no project scripts or installs.
        expect(step.run).not.toMatch(/bun |npm /);
        if (!derivesKey(step)) expect(step.run).not.toContain("release-ios.mjs");
      }
    }
    // In the build job, no step after the EAS CLI's build preparation receives the token, so the
    // plugin's install, prebuild, CocoaPods and Xcode steps run after every token holder has exited.
    const prepare = buildJob.steps.findIndex((step) => step.id === "prepare");
    expect(buildJob.steps[prepare].env.EXPO_TOKEN).toBeDefined();
    for (const step of buildJob.steps.slice(prepare + 1)) expect(step.env?.EXPO_TOKEN).toBeUndefined();
    // The key is derived before the workspace is installed.
    expect(index(/archive-key/)).toBeLessThan(index(/\.github\/actions\/setup/));
    // The GraphQL lookups read the token from stdin as a header line, never as curl config or an argument.
    const lookups = steps.filter(callsExpo);
    expect(lookups).toHaveLength(3);
    for (const lookup of lookups) {
      expect(lookup.run).toContain(`printf 'Authorization: Bearer %s\\n' "$EXPO_TOKEN" | curl -q --fail`);
      expect(lookup.run).toContain("--header @-");
      expect(lookup.run).toContain("2>/dev/null || status=$?");
      expect(lookup.run).not.toMatch(/--config|-K |-H "Authorization|--header "Authorization|header = /);
    }
    // Installs, checks and the artifact transfer never see the token.
    for (const [pattern, job] of [
      [/\.github\/actions\/setup/, "build"],
      [/npm ci/, "build"],
      [/npm ci/, "submit"],
      [/check-no-submissions --build-list/, "build"],
      [/check-no-submissions --build-list/, "submit"],
      [/run-build-plugin/, "build"],
      [/seal-archive/, "build"],
      [/check-no-earlier-submit/, "build"],
      [/check-no-earlier-submit/, "submit"],
      [/xcode-select/, "build"],
      [/build-phase/, "build"],
      [/check-build-log/, "build"],
      [/upload-artifact/, "build"],
      [/download-artifact/, "submit"],
      [/verify-archive/, "submit"],
      [/oauth-env/, "build"],
      [/oauth-env/, "submit"],
      [/same-oauth/, "submit"],
      [/node "\$checks" admit$/m, "build"],
      [/node "\$checks" admit --check-privacy$/m, "submit"],
      [/submission-query --submit-output/, "submit"],
      [/submission-status/, "submit"],
    ])
      expect(steps[index(pattern, job)].env?.EXPO_TOKEN).toBeUndefined();
    expect(source.match(/secrets\./g)).toHaveLength(withToken.length);
  });

  test("keeps every EAS CLI message in private files and shows only a fixed message", () => {
    const eas = steps.filter(runsEas);
    expect(eas.map((step) => [jobOf(step), step.name])).toEqual([
      ["build", "Read the production EAS environment"],
      ["build", "List EAS builds of the commit"],
      ["build", "Prepare the build with the EAS CLI"],
      ["submit", "Read the production EAS environment"],
      ["submit", "List EAS builds of the commit again"],
      ["submit", "Read the production EAS environment again"],
      ["submit", "Submit the build to TestFlight"],
    ]);
    for (const step of eas) {
      expect(step.run).toContain("umask 077");
      // The build keeps its output and errors in one log, in order, so a failure names the phase it stopped in.
      expect(step.run).toMatch(
        step.name === "Prepare the build with the EAS CLI"
          ? /> "\$RUNNER_TEMP\/eas-build\.log" 2>&1 \|\| status=\$\?/
          : /> "\$RUNNER_TEMP\/eas-[a-z-]+\.(json|txt|out)" 2> "\$RUNNER_TEMP\/eas-[a-z-]+\.err" \|\| status=\$\?/,
      );
      expect(step.run).toMatch(/echo "eas [a-z:]+ failed \(exit \$status\)\." >&2/);
    }
    // Each job removes every EAS capture its steps write.
    for (const job of ["build", "submit"]) {
      const written = workflow.jobs[job].steps.map((step) => step.run ?? "").join("\n");
      for (const file of written.matchAll(/"\$RUNNER_TEMP\/(eas-[a-z-]+\.(?:err|out|txt|json|log))"/g))
        expect(cleanupOf(job).run).toContain(`"$RUNNER_TEMP/${file[1]}"`);
    }
  });

  test("an EAS CLI failure shows no signed URL or email, only its exit code", () => {
    const root = mkdtempSync(join(tmpdir(), "release-eas-output-"));
    try {
      const bin = join(root, "eas-toolchain/node_modules/eas-cli/bin");
      mkdirSync(bin, { recursive: true });
      mkdirSync(join(root, "eas-static"));
      const signed = "https://storage.example.invalid/archive.tar.gz?X-Amz-Signature=deadbeefcafe";
      const email = "owner@example.invalid";
      const fake = (code) =>
        `console.log(${JSON.stringify(`upload failed: ${signed}`)}); console.error(${JSON.stringify(
          `request to ${signed} failed; invited ${email}`,
        )}); process.exit(${code});`;
      for (const [code, visible] of [
        [1, /eas [a-z:]+ failed \(exit 1\)\./],
        [0, /^$/],
      ]) {
        writeFileSync(join(bin, "run"), fake(code));
        for (const step of steps.filter(runsEas)) {
          const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run], {
            cwd: join(root, "eas-static"),
            encoding: "utf8",
            timeout: 30_000,
            env: {
              PATH: process.env.PATH,
              RUNNER_TEMP: root,
              RELEASE_SHA: sha,
              BUILD_ID: build.id,
              EXPO_TOKEN: "expo_synthetic_token",
            },
          });
          const shown = `${result.stdout}${result.stderr}`;
          expect({ step: step.name, status: result.status === 0 }).toEqual({ step: step.name, status: code === 0 });
          expect(shown.trim()).toMatch(visible);
          for (const secret of ["X-Amz-Signature", "storage.example.invalid", email, "expo_synthetic_token"])
            expect(shown).not.toContain(secret);
        }
      }
      // The captures hold the output, privately, for the steps that parse it.
      const capture = join(root, "eas-build.log");
      expect(readFileSync(capture, "utf8")).toContain("X-Amz-Signature");
      expect(readFileSync(capture, "utf8")).toContain(email);
      expect(statSync(capture).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, "eas-submit.err")).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, "eas-env-submit.txt")).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, "ipa")).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a malformed EAS response goes from its capture to a parser that quotes none of it", () => {
    const root = mkdtempSync(join(tmpdir(), "release-capture-"));
    try {
      const bin = join(root, "eas-toolchain/node_modules/eas-cli/bin");
      mkdirSync(bin, { recursive: true });
      mkdirSync(join(root, "eas-static"));
      const signed = "https://storage.example.invalid/archive.tar.gz?X-Amz-Signature=deadbeefcafe";
      const email = "owner@example.invalid";
      // Valid enough to look like JSON, but cut off: a parse error would quote it.
      writeFileSync(
        join(bin, "run"),
        `process.stdout.write(${JSON.stringify(`[{"id": "${signed}", "email": "${email}",`)}); process.exit(0);`,
      );
      const repo = new URL("../../../", import.meta.url).pathname;
      const env = { PATH: process.env.PATH, RUNNER_TEMP: root, RELEASE_SHA: sha, EXPO_TOKEN: "expo_synthetic_token" };
      const runStep = (step, cwd) =>
        spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run], {
          cwd,
          env,
          encoding: "utf8",
          timeout: 60_000,
        });
      writeFileSync(join(root, "oauth.json"), JSON.stringify({ issuer: "https://clerk.example.com", clientId: "c" }));
      for (const [job, capture, parse, message] of [
        [
          "build",
          / build:list --platform ios/,
          /submissions-query --build-list/,
          "The EAS build list was not valid JSON.",
        ],
        [
          "submit",
          / submit --profile production/,
          /submission-query --submit-output/,
          "The EAS submit output does not name exactly one submission of this project.",
        ],
        ["submit", / env:list --environment production/, /oauth-env --env-file/, "FITNESS_OAUTH_ISSUER"],
      ]) {
        const captured = runStep(steps[index(capture, job)], join(root, "eas-static"));
        expect(captured.status).toBe(0);
        const parsed = runStep(steps[index(parse, job)], repo);
        const shown = `${captured.stdout}${captured.stderr}${parsed.stdout}${parsed.stderr}`;
        expect(parsed.status).not.toBe(0);
        expect(parsed.stderr).toContain(message);
        for (const secret of ["X-Amz-Signature", "storage.example.invalid", email, "expo_synthetic_token"])
          expect(shown).not.toContain(secret);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("pins every action to a commit and never keeps checkout credentials", () => {
    for (const step of steps.filter((item) => item.uses)) {
      expect(step.uses).toMatch(/^(\.\/\.github\/actions\/[a-z-]+|[\w-]+\/[\w-]+@[0-9a-f]{40})$/);
      if (step.uses.startsWith("actions/checkout@")) {
        expect(step.with["persist-credentials"]).toBe(false);
        expect(step.with.ref).toBe("${{ env.RELEASE_SHA }}");
      }
    }
    // Each job checks out the exact commit once.
    for (const job of [buildJob, submitJob])
      expect(job.steps.filter((step) => step.uses?.startsWith("actions/checkout@"))).toHaveLength(1);
  });

  test("passes inputs and outputs through env, never into scripts", () => {
    for (const step of steps) if (step.run) expect(step.run).not.toContain("${{");
    expect(buildJob.steps[0].env).toEqual({ INPUT_SHA: "${{ inputs.sha }}" });
    expect(buildJob.steps[0].run).toContain('"$INPUT_SHA" != "$RELEASE_SHA"');
    // The build job's one output is the release record the seal step writes; the open step reads it from env.
    expect(buildJob.outputs).toEqual({ release: "${{ steps.seal.outputs.release }}" });
    expect(steps.filter((step) => /GITHUB_OUTPUT/.test(step.run ?? ""))).toEqual([
      steps[index(/seal-archive/, "build")],
    ]);
    expect(steps[index(/seal-archive/, "build")].id).toBe("seal");
    expect(source.match(/needs\.build\.outputs/g)).toHaveLength(1);
    expect(steps[index(/open-archive/, "submit")].env).toEqual({
      EXPO_TOKEN: "${{ secrets.EXPO_TOKEN }}",
      BUILT_RELEASE: "${{ needs.build.outputs.release }}",
    });
    expect(source).not.toContain("GITHUB_ENV");
    expect(source).not.toContain("GITHUB_PATH");
    // A named previous release is confirmed against the workflow's history. Each job finds the
    // previous release itself, with the same command, so the submit job never takes the build's word for it.
    const previous = steps.filter((step) => /release-scope\.mjs --previous-release-from/.test(step.run ?? ""));
    expect(previous.map((step) => [jobOf(step), step.name])).toEqual([
      ["build", "Find the previous release"],
      ["submit", "Find the previous release again"],
    ]);
    for (const step of previous) {
      expect(step.env).toEqual({
        GH_TOKEN: "${{ github.token }}",
        NAMED_RELEASE: "${{ inputs.previous_release }}",
      });
      expect(step.run).toBe(previous[0].run);
      expect(step.run).toContain('--named-release "$NAMED_RELEASE"');
      expect(step.run).toContain('--out "$RUNNER_TEMP/previous-release.txt"');
    }
    expect(source.match(/inputs\.previous_release/g)).toHaveLength(2);
    // The submit job finds it before it opens the archive, which requires the build's record to agree.
    expect(index(/release-scope\.mjs/, "submit")).toBeLessThan(index(/open-archive/, "submit"));
  });

  test("hands the build to the submit job only as a sealed one-day artifact, and removes build files whatever happens", () => {
    expect(source).not.toMatch(/actions\/cache/);
    const uploads = steps.filter((step) => /upload-artifact/.test(step.uses ?? ""));
    const downloads = steps.filter((step) => /download-artifact/.test(step.uses ?? ""));
    expect(uploads).toEqual([steps[index(/upload-artifact/, "build")]]);
    expect(downloads).toEqual([steps[index(/download-artifact/, "submit")]]);
    expect(uploads[0].with).toEqual({
      name: "fitness-ios-sealed-archive",
      path: "${{ runner.temp }}/sealed/app.ipa.sealed",
      "if-no-files-found": "error",
      "retention-days": 1,
      "compression-level": 0,
      // A rerun of the build job replaces its sealed archive; the submit job opens only the one its record names.
      overwrite: true,
    });
    expect(downloads[0].with).toEqual({ name: "fitness-ios-sealed-archive", path: "${{ runner.temp }}/sealed" });
    const seal = index(/seal-archive/, "build");
    expect(steps[seal].run).toContain('--archive "$RUNNER_TEMP/ipa/app.ipa"');
    expect(steps[seal].run).toContain('--out "$RUNNER_TEMP/sealed/app.ipa.sealed"');
    expect(steps[seal].run).toContain('--expected "$RUNNER_TEMP/build-job.json"');
    expect(steps[seal].run).toContain('--quality "$RUNNER_TEMP/quality-build.json"');
    expect(steps[seal].run).toContain('--previous "$RUNNER_TEMP/previous-release.txt"');
    expect(steps[seal].run).toContain('--oauth-file "$RUNNER_TEMP/oauth.json"');
    expect(steps[seal].run).toContain('--key-file "$RUNNER_TEMP/archive-key"');
    expect(steps[seal].env).toBeUndefined();
    expect(index(/upload-artifact/, "build")).toBe(seal + 1);
    const open = index(/open-archive/, "submit");
    expect(open).toBeGreaterThan(index(/download-artifact/, "submit"));
    expect(steps[open].run).toContain('--oauth-file "$RUNNER_TEMP/oauth.json"');
    expect(steps[open].run).toContain('--previous "$RUNNER_TEMP/previous-release.txt"');
    expect(steps[open].run).toContain('--sealed "$RUNNER_TEMP/sealed/app.ipa.sealed"');
    expect(steps[open].run).toContain('--archive-out "$RUNNER_TEMP/ipa/app.ipa"');
    expect(steps[open].run).toContain('--expected-out "$RUNNER_TEMP/build-job.json"');
    expect(steps[open].run).toContain('--quality-out "$RUNNER_TEMP/quality-initial.json"');
    for (const [job, paths] of [
      [
        "build",
        [
          "ipa",
          "sealed",
          "eas-local",
          "eas-build.log",
          "build-job.json",
          "build-handoff.json",
          "archive-key",
          "eas-existing.json",
          "eas-env-pre.txt",
          "oauth.json",
          "eas-toolchain",
          "eas-static",
          "previous-release.txt",
        ],
      ],
      [
        "submit",
        [
          "ipa",
          "sealed",
          "build-job.json",
          "eas-env-submit.txt",
          "eas-existing.json",
          "eas-existing-submissions.json",
          "eas-submission-query.json",
          "eas-submitted.json",
          "oauth.json",
          "eas-toolchain",
          "eas-static",
          "previous-release.txt",
        ],
      ],
    ]) {
      const cleanup = cleanupOf(job);
      expect(cleanup.if).toBe("always()");
      for (const path of paths) expect(cleanup.run).toContain(`"$RUNNER_TEMP/${path}"`);
    }
    // The OAuth settings reach later steps as a private file, passed by path and removed at the end.
    expect(steps[index(/oauth-env/, "build")].run).toContain('--out "$RUNNER_TEMP/oauth.json"');
    expect(steps[index(/oauth-env/, "submit")].run).toContain(
      '--env-file "$RUNNER_TEMP/eas-env-submit.txt" --out "$RUNNER_TEMP/oauth.json"',
    );
    expect(steps[index(/verify-archive/)].run).toContain('--oauth-file "$RUNNER_TEMP/oauth.json"');
    expect(steps[index(/verify-archive/)].run).toContain('--archive "$RUNNER_TEMP/ipa/app.ipa"');
    // Each admission reads them from the file into its own shell, never a step's env block.
    const admissions = steps.filter((step) => /node "\$checks" admit\b/.test(step.run ?? ""));
    expect(admissions.map(jobOf)).toEqual(["build", "submit"]);
    for (const step of admissions) {
      expect(step.run).toContain('oauth="$RUNNER_TEMP/oauth.json"');
      expect(step.run).toContain(
        'RELEASE_OAUTH_ISSUER="$(node "$checks" oauth-value --oauth-file "$oauth" --name issuer)"',
      );
      expect(step.run).toContain(
        'RELEASE_OAUTH_CLIENT_ID="$(node "$checks" oauth-value --oauth-file "$oauth" --name clientId)"',
      );
      expect(step.run).toContain("export RELEASE_OAUTH_ISSUER RELEASE_OAUTH_CLIENT_ID\n");
      expect(step.run.indexOf("export RELEASE_OAUTH")).toBeLessThan(step.run.indexOf('node "$checks" admit'));
    }
    expect(steps.filter((step) => /RELEASE_OAUTH/.test(step.run ?? ""))).toEqual(admissions);
    for (const step of steps) expect(JSON.stringify(step.env ?? {})).not.toContain("OAUTH");
  });

  test("installs the EAS CLI and local build plugin only from the committed lockfile, without scripts", () => {
    const installs = steps.filter((step) => /npm ci/.test(step.run ?? ""));
    expect(installs.map(jobOf)).toEqual(["build", "submit"]);
    // Both jobs run the same install, so the submit job gets its own fresh copy of the locked tools.
    expect(installs[1]).toEqual(installs[0]);
    const install = installs[0].run;
    expect(install).toContain(
      'cp "$GITHUB_WORKSPACE/apps/fitness-ios/release-toolchain/package.json" \\\n  "$GITHUB_WORKSPACE/apps/fitness-ios/release-toolchain/package-lock.json" "$toolchain/"',
    );
    expect(install).toContain('toolchain="$RUNNER_TEMP/eas-toolchain"');
    expect(install).toContain("\nnpm ci --ignore-scripts --no-audit --no-fund\n");
    // check-config checks the lockfile before the install, and check-profile checks what it installed.
    expect(install.indexOf("check-config")).toBeLessThan(install.indexOf("npm ci"));
    expect(install.indexOf("npm ci")).toBeLessThan(install.indexOf("check-profile"));
    expect(install).toContain('test "$installed" = "$version"');
    // No step installs a package by name or version range, and npm runs no other command.
    const scripts = steps.map((step) => step.run ?? "").join("\n");
    expect(scripts).not.toMatch(/\bnpx\b|\bpnpm\b|\byarn\b|\bbunx\b|bun (add|install|x)\b/);
    for (const match of scripts.matchAll(/\bnpm\b.*$/gm))
      expect(match[0]).toBe("npm ci --ignore-scripts --no-audit --no-fund");
    // Every EAS CLI command and the local build plugin run from the locked install.
    for (const step of steps.filter(runsEas)) {
      expect(step.run).toContain('node "$RUNNER_TEMP/eas-toolchain/node_modules/eas-cli/bin/run" ');
      expect(steps.indexOf(step)).toBeGreaterThan(steps.indexOf(installs[jobOf(step) === "build" ? 0 : 1]));
    }
    expect(steps[index(/run-build-plugin/)].run).toContain(
      '--plugin "$RUNNER_TEMP/eas-toolchain/node_modules/eas-cli-local-build-plugin/bin/run"',
    );
  });

  test("builds on the runner with the locked plugin, after every process holding the Expo token has exited", () => {
    const prepare = steps[index(/ build --local --profile production/)];
    expect(prepare.name).toBe("Prepare the build with the EAS CLI");
    expect(jobOf(prepare)).toBe("build");
    expect(prepare.run).toContain('--output "$RUNNER_TEMP/ipa/app.ipa"');
    expect(prepare.run).not.toMatch(/--json|--wait|--auto-submit/);
    expect(prepare.env).toMatchObject({
      EAS_LOCAL_BUILD_PLUGIN_PATH: "${{ github.workspace }}/apps/fitness-ios/scripts/local-build-plugin.sh",
      EAS_LOCAL_BUILD_WORKINGDIR: "${{ runner.temp }}/eas-local",
    });
    // The plugin runs in the next step, from the handoff, without the token, into the same private log.
    const build = index(/run-build-plugin/);
    expect(build).toBe(index(/ build --local --profile production/) + 1);
    expect(steps[build].name).toBe("Build on the runner");
    expect(steps[build].env).toEqual({ NO_COLOR: "1" });
    expect(steps[build]["working-directory"]).toBe("apps/fitness-ios");
    expect(steps[build]["timeout-minutes"]).toBe(150);
    expect(steps[build].run).toContain('--handoff "$RUNNER_TEMP/build-handoff.json"');
    expect(steps[build].run).toContain(
      '--plugin "$RUNNER_TEMP/eas-toolchain/node_modules/eas-cli-local-build-plugin/bin/run"',
    );
    expect(steps[build].run).toContain('>> "$RUNNER_TEMP/eas-build.log" 2>&1 || status=$?');
    expect(steps[build].run).toContain("umask 077");
    expect(steps[index(/check-profile/)].run).toContain(
      '--plugin-package "$toolchain/node_modules/eas-cli-local-build-plugin/package.json"',
    );
    // Xcode 26.6 is selected and checked after the workspace install, before the build.
    const xcode = index(/xcode-select/);
    expect(steps[xcode].run).toContain("sudo xcode-select -s /Applications/Xcode_26.6.app");
    expect(steps[xcode].run).toContain("node apps/fitness-ios/scripts/native.mjs xcode 26.6");
    expect(xcode).toBeGreaterThan(index(/\.github\/actions\/setup/));
    expect(xcode).toBeLessThan(index(/ build --local --profile production/));
    // The build log stays in the build job, which checks it for the Xcode check before sealing the archive.
    const buildLog = index(/check-build-log/);
    expect(steps[buildLog].run).toBe(
      'node apps/fitness-ios/scripts/release-ios.mjs check-build-log --log "$RUNNER_TEMP/eas-build.log"',
    );
    expect(buildLog).toBe(index(/build-phase --log/) + 1);
    expect(index(/seal-archive/)).toBe(buildLog + 1);
    for (const step of submitJob.steps) expect(text(step)).not.toContain("eas-build.log");
  });
  test("verifies and submits on a fresh runner that never ran the build or its dependencies", () => {
    const submitSteps = submitJob.steps.map(text).join("\n");
    // The submit job installs no workspace dependencies, selects no Xcode and runs no build.
    for (const pattern of [
      /\.github\/actions\/setup/,
      /xcode-select/,
      / build --local/,
      /EAS_LOCAL_BUILD/,
      /local-build-plugin\.sh/,
      /record-build-job/,
      /run-build-plugin/,
      /archive-key/,
    ])
      expect(submitSteps).not.toMatch(pattern);
    // The build job verifies nothing it hands over and never submits.
    for (const pattern of [/verify-archive/, / submit --profile/, /submission-/, /check-privacy/])
      expect(buildJob.steps.map(text).join("\n")).not.toMatch(pattern);
    // The submit job checks the archive against the production environment it reads itself, and
    // repeats the EAS and GitHub duplicate checks, so a rerun of this job alone is checked again.
    const order = [
      index(/actions\/checkout@/, "submit"),
      index(/Require a clean checkout/, "submit"),
      index(/npm ci/, "submit"),
      index(/download-artifact/, "submit"),
      index(/ env:list --environment production/, "submit"),
      index(/oauth-env --env-file "\$RUNNER_TEMP\/eas-env-submit\.txt"/, "submit"),
      index(/open-archive/, "submit"),
      index(/verify-archive/, "submit"),
      index(/admit --check-privacy/, "submit"),
      index(/ build:list --platform ios/, "submit"),
      index(/submissions-query --build-list/, "submit"),
      index(/eas-existing-submissions\.json" 2>\/dev\/null/, "submit"),
      index(/check-no-submissions --build-list/, "submit"),
      index(/check-no-earlier-submit/, "submit"),
      index(/ submit --profile production/, "submit"),
    ];
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    // The duplicate checks run the same commands in both jobs.
    for (const pattern of [
      / build:list --platform ios/,
      /submissions-query --build-list/,
      /eas-existing-submissions\.json" 2>\/dev\/null/,
      /check-no-submissions --build-list/,
      /check-no-earlier-submit/,
    ])
      expect(steps[index(pattern, "submit")].run).toBe(steps[index(pattern, "build")].run);
    expect(steps[index(/verify-archive/)].run).toContain('--expected "$RUNNER_TEMP/build-job.json"');
    expect(steps[index(/verify-archive/)].run).not.toContain("--log");
    expect(steps[index(/Require a clean checkout/, "submit")].run).toBe(
      steps[index(/Require a clean checkout/, "build")].run,
    );
    // The submit checkout keeps the history the release-range check reads.
    expect(steps[index(/actions\/checkout@/, "submit")].with["fetch-depth"]).toBe(0);
  });
  test("the plugin wrapper records the build job and hands it off, and the plugin starts from it without the token", () => {
    const wrapper = new URL("../scripts/local-build-plugin.sh", import.meta.url).pathname;
    const script = new URL("../scripts/release-ios.mjs", import.meta.url).pathname;
    expect(statSync(wrapper).mode & 0o111).toBe(0o111);
    const root = mkdtempSync(join(tmpdir(), "release-plugin-wrapper-"));
    try {
      const plugin = join(root, "eas-toolchain/node_modules/eas-cli-local-build-plugin/bin/run");
      mkdirSync(dirname(plugin), { recursive: true });
      writeFileSync(
        plugin,
        `require("node:fs").writeFileSync(${JSON.stringify(join(root, "plugin-ran.json"))}, JSON.stringify({
          token: process.env.EXPO_TOKEN ?? null,
          input: process.env.EAS_LOCAL_BUILD_PLUGIN_INPUT ?? null,
          artifact: process.env.EAS_LOCAL_BUILD_ARTIFACT_PATH ?? null,
          oauth: process.env.FITNESS_OAUTH_CLIENT_ID ?? null,
          step: process.env.STEP_VARIABLE ?? null,
          cwd: process.cwd(),
        })); process.exit(Number(process.env.PLUGIN_EXIT ?? 0));`,
      );
      const input = {
        job: { platform: "ios", version: { buildNumber: "14" }, secrets: { buildCredentials: { p12: "synthetic" } } },
        metadata: {
          buildProfile: "production",
          distribution: "store",
          gitCommitHash: sha,
          appVersion: "1.0.0",
          appBuildVersion: "14",
        },
      };
      const encoded = (job) => Buffer.from(JSON.stringify(job)).toString("base64");
      // The EAS CLI starts the wrapper with the job, the production EAS environment and its own variables.
      const runWrapper = (job) =>
        spawnSync(wrapper, [], {
          encoding: "utf8",
          timeout: 30_000,
          env: {
            PATH: process.env.PATH,
            RUNNER_TEMP: root,
            RELEASE_SHA: sha,
            EXPO_TOKEN: "expo_synthetic_token",
            EAS_LOCAL_BUILD_PLUGIN_INPUT: encoded(job),
            EAS_LOCAL_BUILD_ARTIFACT_PATH: join(root, "ipa/app.ipa"),
            FITNESS_OAUTH_CLIENT_ID: "client_from_eas",
            STEP_VARIABLE: "from the EAS CLI step",
          },
        });
      const result = runWrapper(input);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("The local build job builds 1.0.0 (14) of the qualified commit.");
      // The wrapper starts no plugin.
      expect(existsSync(join(root, "plugin-ran.json"))).toBe(false);
      const record = openedFile(join(root, "build-job.json"));
      const recordText = record.bytes.toString("utf8");
      expect(JSON.parse(recordText)).toEqual({ sha, version: "1.0.0", buildNumber: "14" });
      expect(recordText).not.toContain("synthetic");
      expect(record.mode).toBe(0o600);
      const handoff = join(root, "build-handoff.json");
      const handoffFile = openedFile(handoff);
      expect(handoffFile.mode).toBe(0o600);
      const saved = handoffFile.bytes.toString("utf8");
      expect(saved).not.toContain("expo_synthetic_token");
      expect(JSON.parse(saved).env.EAS_LOCAL_BUILD_PLUGIN_INPUT).toBe(encoded(input));

      // The next step, without the token, starts the plugin from the handoff and deletes it.
      const step = (env) =>
        spawnSync(process.execPath, [script, "run-build-plugin", "--handoff", handoff, "--plugin", plugin], {
          cwd: root,
          encoding: "utf8",
          timeout: 30_000,
          env: { PATH: process.env.PATH, RUNNER_TEMP: root, STEP_VARIABLE: "from the build step", ...env },
        });
      // Even a token in the step's own environment never reaches the plugin.
      const built = step({ EXPO_TOKEN: "expo_synthetic_token" });
      expect(built.status).toBe(0);
      expect(existsSync(handoff)).toBe(false);
      expect(JSON.parse(readFileSync(join(root, "plugin-ran.json"), "utf8"))).toEqual({
        token: null,
        input: encoded(input),
        artifact: join(root, "ipa/app.ipa"),
        oauth: "client_from_eas",
        step: "from the build step",
        cwd: realpathSync(root),
      });
      // A second handoff never replaces the first record.
      expect(runWrapper(input).status).not.toBe(0);
      rmSync(join(root, "build-job.json"));
      expect(runWrapper(input).status).toBe(0);
      // A failed plugin fails the step with its exit code.
      const failed = step({ PLUGIN_EXIT: "3" });
      expect(failed.status).not.toBe(0);
      expect(failed.stderr.trim()).toBe("The local build plugin failed (exit 3).");
      // Without a handoff, nothing starts.
      const missing = step({});
      expect(missing.status).not.toBe(0);
      // A job for another commit stops before anything is handed off.
      rmSync(join(root, "build-job.json"));
      const other = runWrapper({ ...input, metadata: { ...input.metadata, gitCommitHash: "b".repeat(40) } });
      expect(other.status).not.toBe(0);
      expect(other.stdout).toBe("");
      expect(other.stderr.trim()).toBe("The local build job is not a production store build of the qualified commit.");
      expect(existsSync(handoff)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("submits once without letting EAS set up TestFlight groups, then reports the submission's status", () => {
    const submit = index(/ submit --profile production/);
    expect(steps[submit].run).toContain("--no-auto-testflight-setup");
    expect(steps[submit].run).toContain('--path "$RUNNER_TEMP/ipa/app.ipa"');
    expect(steps[submit].name).toBe(submitStep);
    expect(steps.filter((step) => step.name === submitStep)).toHaveLength(1);
    const query = index(/submission-query --submit-output/);
    const lookup = index(/eas-submitted\.json" 2>\/dev\/null/);
    const report = index(/submission-status --query/);
    expect([submit, query, lookup, report]).toEqual([submit, submit + 1, submit + 2, submit + 3]);
    expect(steps[query].run).toContain('--submit-output "$RUNNER_TEMP/eas-submit.out"');
    expect(steps[lookup].run).toContain('--data "@$RUNNER_TEMP/eas-submission-query.json"');
    expect(steps[lookup].run).toContain("--retry 2 --retry-max-time 180 --connect-timeout 10 --max-time 60");
    expect(steps[lookup].run).toContain('--output "$RUNNER_TEMP/eas-submitted.json"');
    expect(steps[submit].run).not.toContain("--retry");
    expect(steps[report].run).toContain(
      '--query "$RUNNER_TEMP/eas-submission-query.json" --file "$RUNNER_TEMP/eas-submitted.json"',
    );
  });

  test("runs every EAS step that holds the token, except the build, from the static directory", () => {
    const easBuild = steps[index(/ build --local --profile production/)];
    const others = steps.filter((step) => runsEas(step) && step !== easBuild);
    expect(others).toHaveLength(6);
    for (const step of others) {
      expect(step["working-directory"]).toBe("${{ runner.temp }}/eas-static");
      expect(step.env).toMatchObject({
        EAS_NO_VCS: "1",
        EAS_PROJECT_ROOT: "${{ runner.temp }}/eas-static",
        EXPO_NO_DOTENV: "1",
      });
    }
    // The build preparation is the only step with the token in the workspace.
    expect(steps.filter((step) => step.env?.EXPO_TOKEN && step["working-directory"] === "apps/fitness-ios")).toEqual([
      easBuild,
    ]);
    expect(easBuild.env).toMatchObject({
      EXPO_NO_DOTENV: "1",
      EAS_SKIP_AUTO_FINGERPRINT: "1",
      EXPO_NO_CAPABILITY_SYNC: "1",
    });
    expect(easBuild.env.EAS_NO_VCS).toBeUndefined();
    // The workspace is installed only for the build, after the other pre-build EAS steps.
    const setup = index(/\.github\/actions\/setup/);
    expect(steps.filter((step) => step.uses === "./.github/actions/setup")).toHaveLength(1);
    expect(setup).toBeGreaterThan(index(/eas-env-pre\.err/));
    expect(setup).toBeGreaterThan(index(/ build:list --platform ios/));
    expect(setup).toBeLessThan(index(/ build --local --profile production/));
    for (const job of ["build", "submit"]) {
      expect(steps[index(/check-config/, job)].run).toContain('--static-dir "$RUNNER_TEMP/eas-static"');
      expect(cleanupOf(job).run).toContain('"$RUNNER_TEMP/eas-static"');
    }
  });
  test("every qualification requires Quality on the exact main commit, and the first and last every pull request since the previous TestFlight release", () => {
    const calls = steps.filter((step) => /require-release-checks\.mjs/.test(step.run ?? ""));
    expect(calls.map(jobOf)).toEqual(["build", "build", "submit"]);
    const range = '--previous "$(cat "$RUNNER_TEMP/previous-release.txt")" ';
    for (const [position, output] of ["quality-initial", "quality-build", "quality-submit"].entries()) {
      expect(calls[position].run).toContain(
        `node scripts/require-release-checks.mjs --sha "$RELEASE_SHA" ${position === 1 ? "" : range}> "$RUNNER_TEMP/${output}.json"`,
      );
      expect(calls[position].env).toEqual({ GH_TOKEN: "${{ github.token }}" });
    }
    expect(source.match(/require-release-checks\.mjs/g)).toHaveLength(3);
    // The submit job compares its qualification with the one the build job sealed with the archive,
    // and checks the range from the previous release the build job found, sealed with it.
    expect(calls[2].run).toContain(
      'same-quality --initial "$RUNNER_TEMP/quality-initial.json" --current "$RUNNER_TEMP/quality-submit.json"',
    );
    expect(index(/open-archive/)).toBeLessThan(steps.indexOf(calls[2]));
    // TestFlight releases do not wait for Fitness iOS Verification.
    expect(source).not.toContain("--ios");
    expect(source).not.toContain("fitness-ios-verify");
    expect(workflow.permissions.actions).toBe("read");
  });
  test("refuses a commit with a submitted build, and qualifies again immediately before each EAS change", () => {
    const qualify = index(/Qualify exact main source before installing/);
    const profile = index(/check-profile/, "build");
    const handOff = index(/oauth-env --env-file "\$RUNNER_TEMP\/eas-env-pre.txt"/);
    const admitBuild = index(/node "\$checks" admit$/m);
    const list = index(/ build:list --platform ios/);
    const commitQuery = index(/submissions-query --build-list/);
    const commitLookup = index(/eas-existing-submissions\.json" 2>\/dev\/null/);
    const noSubmittedBuild = index(/check-no-submissions --build-list/);
    const noEarlierRun = index(/check-no-earlier-submit/, "build");
    const setup = index(/\.github\/actions\/setup/);
    const xcode = index(/xcode-select/);
    const clean = index(/Require a clean checkout/, "build");
    const guidePictures = index(/Require production to serve the build's guide pictures/);
    const recordsContract = index(/Require production to serve the build's records contract/);
    const requalifyBuild = index(/quality-build\.json/);
    const easBuild = index(/ build --local --profile production/);
    const phase = index(/build-phase --log/);
    const seal = index(/seal-archive/);
    const open = index(/open-archive/);
    const verify = index(/verify-archive/);
    const readmit = index(/admit --check-privacy/);
    const noEarlierRunSubmit = index(/check-no-earlier-submit/, "submit");
    const guidePicturesSubmit = index(/Require production to still serve the build's guide pictures/);
    const recordsContractSubmit = index(/Require production to still serve the build's records contract/);
    const finalEnvironment = index(/eas-env-final\.err/);
    const sameOAuth = index(/same-oauth/);
    const requalifySubmit = index(/quality-submit\.json/);
    const submit = index(/ submit --profile production/);
    const order = [
      qualify,
      profile,
      handOff,
      admitBuild,
      list,
      commitQuery,
      commitLookup,
      noSubmittedBuild,
      noEarlierRun,
      setup,
      xcode,
      clean,
      guidePictures,
      recordsContract,
      requalifyBuild,
      easBuild,
      phase,
      seal,
      open,
      verify,
      readmit,
      noEarlierRunSubmit,
      guidePicturesSubmit,
      recordsContractSubmit,
      finalEnvironment,
      sameOAuth,
      requalifySubmit,
      submit,
    ];
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    // The qualification steps sit right before the EAS change they guard.
    expect(easBuild).toBe(requalifyBuild + 1);
    expect(submit).toBe(requalifySubmit + 1);
    // Production's OAuth issuer and client are read again after verification, and must be the
    // pair the archive was opened and verified with, just before the last qualification.
    expect(sameOAuth).toBe(finalEnvironment + 1);
    expect(requalifySubmit).toBe(sameOAuth + 1);
    expect(steps[sameOAuth].run).toContain(
      'oauth-env --env-file "$RUNNER_TEMP/eas-env-final.txt" --out "$RUNNER_TEMP/oauth-final.json"',
    );
    expect(steps[sameOAuth].run).toContain(
      'same-oauth --expected "$RUNNER_TEMP/oauth.json" --current "$RUNNER_TEMP/oauth-final.json"',
    );
    expect(cleanupOf("submit").run).toContain('"$RUNNER_TEMP/oauth-final.json"');
    for (const position of [requalifyBuild, requalifySubmit]) expect(steps[position].run).toContain("same-quality");
    // Production serves the build's guide pictures before it's built and again before it's submitted.
    for (const position of [guidePictures, guidePicturesSubmit])
      expect(steps[position].run).toBe("node apps/fitness/scripts/check-guide-assets.ts https://fitness.bent.build");
    // And it serves the records contract the build declares, both times.
    for (const position of [recordsContract, recordsContractSubmit])
      expect(steps[position].run).toBe(
        "node apps/fitness/scripts/check-records-contract.ts https://fitness.bent.build",
      );
    expect(recordsContract).toBe(guidePictures + 1);
    expect(recordsContractSubmit).toBe(guidePicturesSubmit + 1);
    expect(steps[easBuild]["timeout-minutes"]).toBe(30);
    expect(steps[easBuild + 1]["timeout-minutes"]).toBe(150);
    // A commit with no earlier EAS build sends no lookup.
    expect(steps[commitLookup].run).toContain('if [[ ! -s "$RUNNER_TEMP/eas-existing-query.json" ]]; then');
    expect(steps[list].run).toContain("--limit 50");
    // The earlier-run check reads GitHub with the workflow's read-only token, in each job, so a rerun of
    // the submit job alone is refused once an earlier attempt started the submission.
    for (const position of [noEarlierRun, noEarlierRunSubmit]) {
      expect(steps[position].env).toEqual({ GH_TOKEN: "${{ github.token }}" });
      expect(steps[position].run).toBe(
        'node apps/fitness-ios/scripts/release-ios.mjs check-no-earlier-submit --sha "$RELEASE_SHA"',
      );
    }
  });
});

describe("the release subcommands", () => {
  const script = new URL("../scripts/release-ios.mjs", import.meta.url).pathname;
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 30_000 });

  test("read only the options each subcommand takes", () => {
    expect(options(["--sha", sha, "--check-privacy"], { values: ["--sha"], flags: ["--check-privacy"] })).toEqual({
      "--sha": sha,
      "--check-privacy": true,
    });
    expect(() => options(["--other", "x"], { values: ["--sha"] })).toThrow("Unexpected argument --other");
    expect(() => options(["--sha"], { values: ["--sha"] })).toThrow("Unexpected argument --sha");
    expect(() => options(["--sha", "a", "--sha", "b"], { values: ["--sha"] })).toThrow("Unexpected argument --sha");
    const unknown = run("credentials");
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain(
      "Run one of: check-config, check-profile, oauth-env, oauth-value, admit, same-oauth, same-quality, submissions-query, check-no-submissions, check-no-earlier-submit, build-phase, check-build-log, archive-key, run-build-plugin, seal-archive, open-archive, record-build-job, verify-archive, submission-query, submission-status, summary.",
    );
  });

  test("check-config reads the pinned EAS CLI and the project, and refuses an .easignore", async () => {
    expect(await configSummary()).toMatchObject({ easCliVersion: "27.11.0", projectId });
    const result = run("check-config");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ easCliVersion: "27.11.0", projectId });
    const root = mkdtempSync(join(tmpdir(), "release-easignore-"));
    try {
      expect(() => checkNoEasIgnore(root)).not.toThrow();
      writeFileSync(join(root, ".easignore"), "");
      expect(() => checkNoEasIgnore(root)).toThrow(".easignore");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the release toolchain locks the EAS CLI and plugin at eas.json's version, every package with a sha512 hash", async () => {
    const read = (path) => JSON.parse(readFileSync(new URL(`../release-toolchain/${path}`, import.meta.url), "utf8"));
    const manifest = read("package.json");
    const lock = read("package-lock.json");
    expect(toolchainPackages).toEqual(["eas-cli", "eas-cli-local-build-plugin"]);
    expect(manifest.dependencies).toEqual({ "eas-cli": "27.11.0", "eas-cli-local-build-plugin": "27.11.0" });
    // The overrides take the patched cross-spawn, tar and ws that eas-cli 27.11.0 pins below.
    expect(manifest.overrides).toEqual({ "cross-spawn": "7.1.2", tar: "8.1.0", ws: "8.23.1" });
    for (const [name, pinned] of Object.entries(manifest.overrides))
      for (const [path, entry] of Object.entries(lock.packages))
        if (path.endsWith(`node_modules/${name}`)) expect(entry.version).toBe(pinned);
    expect(() => checkReleaseToolchain(manifest, lock, "27.11.0")).not.toThrow();
    // The committed lockfile resolves every package from the npm registry.
    const entries = Object.entries(lock.packages).filter(([path]) => path !== "");
    expect(entries.length).toBeGreaterThan(100);
    for (const [, entry] of entries) {
      expect(entry.resolved).toStartWith("https://registry.npmjs.org/");
      expect(entry.integrity).toMatch(/^sha512-/);
    }
    const clone = (value) => structuredClone(value);
    const withEntry = (change) => {
      const changed = clone(lock);
      change(changed.packages["node_modules/eas-cli"]);
      return changed;
    };
    for (const [found, foundLock, version, message] of [
      [manifest, lock, "27.12.0", "at eas.json's EAS CLI version"],
      [{ ...manifest, dependencies: { ...manifest.dependencies, other: "1.0.0" } }, lock, "27.11.0", "exactly"],
      [
        { ...manifest, dependencies: { "eas-cli": "^27.11.0", "eas-cli-local-build-plugin": "27.11.0" } },
        lock,
        "27.11.0",
        "exactly",
      ],
      [{ ...manifest, scripts: { postinstall: "node x" } }, lock, "27.11.0", "no scripts"],
      [{ ...manifest, private: false }, lock, "27.11.0", "exactly"],
      [manifest, { ...lock, lockfileVersion: 2 }, "27.11.0", "version 3"],
      [manifest, withEntry((entry) => (entry.version = "27.10.0")), "27.11.0", "at eas.json's version"],
      [
        manifest,
        withEntry((entry) => (entry.resolved = "git+https://github.com/example/eas-cli.git#abc")),
        "27.11.0",
        "npm registry",
      ],
      [
        manifest,
        withEntry((entry) => (entry.resolved = "https://registry.example.invalid/eas-cli/-/eas-cli-27.11.0.tgz")),
        "27.11.0",
        "npm registry",
      ],
      [manifest, withEntry((entry) => delete entry.integrity), "27.11.0", "sha512 hash"],
      [manifest, withEntry((entry) => (entry.integrity = "sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=")), "27.11.0", "sha512"],
      [manifest, withEntry((entry) => (entry.link = true)), "27.11.0", "linked package"],
      [{ ...manifest, overrides: { ...manifest.overrides, ws: "^8.23.1" } }, lock, "27.11.0", "exact versions"],
      [{ ...manifest, overrides: { "eas-cli": "27.12.0" } }, lock, "27.11.0", "exact versions"],
      [{ ...manifest, overrides: ["ws"] }, lock, "27.11.0", "exact versions"],
      [{ ...manifest, overrides: { ws: { ".": "8.23.1" } } }, lock, "27.11.0", "exact versions"],
      [{ ...manifest, overrides: { ...manifest.overrides, ws: "8.23.2" } }, lock, "27.11.0", "every copy of ws"],
      [{ ...manifest, overrides: { "not-in-the-lock": "1.0.0" } }, lock, "27.11.0", "every copy of not-in-the-lock"],
      [
        manifest,
        (() => {
          const changed = clone(lock);
          changed.packages["node_modules/eas-cli/node_modules/tar"] = {
            ...changed.packages["node_modules/tar"],
            version: "7.5.22",
          };
          return changed;
        })(),
        "27.11.0",
        "every copy of tar",
      ],
    ])
      expect(() => checkReleaseToolchain(found, foundLock, version)).toThrow(message);
    // A package bundled in another package's tarball is covered by that tarball's hash.
    const bundled = clone(lock);
    bundled.packages["node_modules/eas-cli/node_modules/bundled-example"] = { version: "1.0.0", inBundle: true };
    expect(() => checkReleaseToolchain(manifest, bundled, "27.11.0")).not.toThrow();
    // check-config refuses a toolchain that disagrees with eas.json.
    const root = mkdtempSync(join(tmpdir(), "release-toolchain-"));
    try {
      const app = new URL("../", import.meta.url).pathname;
      for (const path of [
        "eas.json",
        "app.config.ts",
        "src/config/variants.ts",
        "release-toolchain/package.json",
        "release-toolchain/package-lock.json",
      ]) {
        mkdirSync(dirname(join(root, "apps/fitness-ios", path)), { recursive: true });
        writeFileSync(join(root, "apps/fitness-ios", path), readFileSync(join(app, path)));
      }
      expect(await configSummary(root)).toMatchObject({ easCliVersion: "27.11.0", projectId });
      writeFileSync(
        join(root, "apps/fitness-ios/release-toolchain/package.json"),
        JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, "eas-cli": "27.10.0" } }),
      );
      await expect(configSummary(root)).rejects.toThrow("at eas.json's EAS CLI version");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the release record is checked strictly and always serialized in one order", () => {
    const release = {
      sha,
      archiveSha256: "b".repeat(64),
      version: "1.0.0",
      buildNumber: "14",
      qualityRunId: 101,
      qualityAttempt: 1,
      previousRelease: "c".repeat(40),
    };
    expect(JSON.stringify(builtRelease({ ...release }))).toBe(JSON.stringify(release));
    const reordered = Object.fromEntries(Object.entries(release).reverse());
    expect(JSON.stringify(builtRelease(reordered))).toBe(JSON.stringify(release));
    for (const value of [
      null,
      "text",
      { ...release, sha: "A".repeat(40) },
      { ...release, archiveSha256: "B".repeat(64) },
      { ...release, archiveSha256: "b".repeat(63) },
      { ...release, version: "1.0.0 owner@example.invalid" },
      { ...release, buildNumber: 14 },
      { ...release, qualityRunId: "101" },
      { ...release, qualityAttempt: 0 },
      { ...release, previousRelease: "" },
      { ...release, previousRelease: "c".repeat(39) },
      { ...release, extra: "x" },
    ])
      expect(() => builtRelease(value)).toThrow("not a commit, hash, app version or Quality run");
    // The previous release is an earlier commit, so the range of pull requests it bounds is never empty.
    expect(() => builtRelease({ ...release, previousRelease: sha })).toThrow(
      "The previous release must be an earlier commit than the release.",
    );
    expect(runIdFrom({ GITHUB_RUN_ID: "123456" })).toBe("123456");
    for (const runId of [undefined, "", "0", "12a", "-1"])
      expect(() => runIdFrom({ GITHUB_RUN_ID: runId })).toThrow("GITHUB_RUN_ID");
    expect(() => archiveKey("", "1", sha)).toThrow("Pass EXPO_TOKEN");
    expect(() => archiveKey(undefined, "1", sha)).toThrow("Pass EXPO_TOKEN");
    // The key is fixed for a run and commit, and differs for any other.
    const token = "expo_synthetic_token_value";
    expect(archiveKey(token, "1", sha).equals(archiveKey(token, "1", sha))).toBe(true);
    expect(archiveKey(token, "1", sha).includes(Buffer.from(token))).toBe(false);
    expect(archiveKey(token, "2", sha).equals(archiveKey(token, "1", sha))).toBe(false);
  });

  test("the sealed archive opens only with this run's token, commit, release record and admitted OAuth pair", () => {
    const archive = Buffer.from("PK synthetic archive bytes ".repeat(64));
    const release = builtRelease({
      sha,
      archiveSha256: createHash("sha256").update(archive).digest("hex"),
      version: "1.0.0",
      buildNumber: "14",
      qualityRunId: 101,
      qualityAttempt: 1,
      previousRelease: "c".repeat(40),
    });
    const admitted = { issuer: "https://clerk.example.com", clientId: "client_a" };
    const token = "expo_synthetic_token_value";
    const key = archiveKey(token, "123", sha);
    const sealed = sealArchive(archive, release, admitted, key);
    expect(sealed.includes(Buffer.from("synthetic archive"))).toBe(false);
    expect(sealed.includes(Buffer.from("client_a"))).toBe(false);
    expect(openSealedArchive(sealed, release, { ...admitted }, key).equals(archive)).toBe(true);
    // Two seals of one archive differ, since each takes a fresh IV.
    expect(sealArchive(archive, release, admitted, key).equals(sealed)).toBe(false);
    const refused = "did not open with this run's key";
    for (const otherKey of [
      archiveKey("expo_other_token_value", "123", sha),
      archiveKey(token, "124", sha),
      archiveKey(token, "123", "b".repeat(40)),
    ])
      expect(() => openSealedArchive(sealed, release, admitted, otherKey)).toThrow(refused);
    for (const changed of [
      { ...release, buildNumber: "15" },
      { ...release, version: "1.0.1" },
      { ...release, qualityAttempt: 2 },
      { ...release, previousRelease: "d".repeat(40) },
      { ...release, archiveSha256: "c".repeat(64) },
    ])
      expect(() => openSealedArchive(sealed, changed, admitted, key)).toThrow(refused);
    // Production switched to another accepted client, or issuer, after the build was admitted.
    for (const current of [
      { ...admitted, clientId: "client_b" },
      { ...admitted, issuer: "https://clerk.other.example.com" },
    ])
      expect(() => openSealedArchive(sealed, release, current, key)).toThrow(refused);
    expect(() =>
      openSealedArchive(sealed, release, { issuer: "http://clerk.example.com", clientId: "a" }, key),
    ).toThrow("FITNESS_OAUTH_ISSUER");
    for (const position of [0, 12, 28, sealed.length - 1]) {
      const tampered = Buffer.from(sealed);
      tampered[position] ^= 1;
      expect(() => openSealedArchive(tampered, release, admitted, key)).toThrow(refused);
    }
    expect(() => openSealedArchive(sealed.subarray(0, 28), release, admitted, key)).toThrow(
      "not one the build job sealed",
    );
    // A seal whose record names another hash opens, but the archive must match the record.
    const misrecorded = { ...release, archiveSha256: "d".repeat(64) };
    expect(() =>
      openSealedArchive(sealArchive(archive, misrecorded, admitted, key), misrecorded, admitted, key),
    ).toThrow("not the one the build job recorded");
  });

  test("the plugin starts with the variables the EAS CLI passed it, never the Expo token", () => {
    expect(() => buildHandoff({ PATH: "/bin" })).toThrow("no job");
    const handoff = buildHandoff({
      EXPO_TOKEN: "expo_synthetic_token",
      EAS_LOCAL_BUILD_PLUGIN_INPUT: "e30=",
      EAS_LOCAL_BUILD_WORKINGDIR: "/runner/temp/eas-local",
      __API_SERVER_URL: "https://api.expo.dev/",
      FITNESS_OAUTH_ISSUER: "https://clerk.example.com",
      GITHUB_OUTPUT: "/runner/prepare-step-output",
      PATH: "/prepare/bin",
    });
    expect(handoff.env.EXPO_TOKEN).toBeUndefined();
    const env = pluginEnvironment(handoff, {
      PATH: "/build/bin",
      GITHUB_OUTPUT: "/runner/build-step-output",
      EAS_LOCAL_BUILD_WORKINGDIR: "/elsewhere",
      EXPO_TOKEN: "expo_synthetic_token",
    });
    expect(env).toEqual({
      // The build step's own runner variables stay.
      PATH: "/build/bin",
      GITHUB_OUTPUT: "/runner/build-step-output",
      // The plugin's variables come from the EAS CLI, as do variables the step doesn't set.
      EAS_LOCAL_BUILD_WORKINGDIR: "/runner/temp/eas-local",
      EAS_LOCAL_BUILD_PLUGIN_INPUT: "e30=",
      __API_SERVER_URL: "https://api.expo.dev/",
      FITNESS_OAUTH_ISSUER: "https://clerk.example.com",
    });
    for (const broken of [null, {}, { env: {} }, { env: { EAS_LOCAL_BUILD_PLUGIN_INPUT: 1 } }])
      expect(() => pluginEnvironment(broken, {})).toThrow("no build job");
  });
  test("seal-archive and open-archive carry the archive between the jobs and show only validated values", () => {
    const script = new URL("../scripts/release-ios.mjs", import.meta.url).pathname;
    const root = mkdtempSync(join(tmpdir(), "release-seal-"));
    try {
      const token = "expo_synthetic_token_value";
      const archive = Buffer.from("PK synthetic signed archive ".repeat(128));
      const build = join(root, "build");
      const submit = join(root, "submit");
      mkdirSync(join(build, "ipa"), { recursive: true });
      mkdirSync(submit);
      const previous = "c".repeat(40);
      const admitted = { issuer: "https://clerk.example.com", clientId: "client_a" };
      writeFileSync(join(build, "ipa/app.ipa"), archive);
      writeFileSync(join(build, "build-job.json"), JSON.stringify({ sha, version: "1.0.0", buildNumber: "14" }));
      writeFileSync(
        join(build, "quality-build.json"),
        JSON.stringify({ sha, qualityRunId: 101, qualityAttempt: 1, extra: "ignored" }),
      );
      writeFileSync(join(build, "previous-release.txt"), `${previous}\n`);
      writeFileSync(join(build, "oauth.json"), JSON.stringify(admitted));
      const output = join(build, "github-output");
      writeFileSync(output, "earlier=1\n");
      const command = (args, env) =>
        spawnSync(process.execPath, [script, ...args], {
          encoding: "utf8",
          timeout: 30_000,
          env: { PATH: process.env.PATH, GITHUB_RUN_ID: "123", ...env },
        });
      // Before the build, a step with the token derives the key.
      const keyFile = join(build, "archive-key");
      const derived = command(["archive-key", "--sha", sha, "--out", keyFile], { EXPO_TOKEN: token });
      expect(derived.status).toBe(0);
      expect(derived.stdout).toBe("Derived this run's archive key.\n");
      const key = openedFile(keyFile);
      expect(key.mode).toBe(0o600);
      expect(key.bytes.equals(archiveKey(token, "123", sha))).toBe(true);
      expect(command(["archive-key", "--sha", sha, "--out", join(build, "no-key")], {}).stderr.trim()).toBe(
        "Pass EXPO_TOKEN to derive the archive key.",
      );
      // After the build, the seal step has no token.
      const sealArgs = [
        "seal-archive",
        "--archive",
        join(build, "ipa/app.ipa"),
        "--expected",
        join(build, "build-job.json"),
        "--quality",
        join(build, "quality-build.json"),
        "--previous",
        join(build, "previous-release.txt"),
        "--oauth-file",
        join(build, "oauth.json"),
        "--key-file",
        keyFile,
        "--sha",
        sha,
        "--out",
        join(build, "sealed/app.ipa.sealed"),
        "--github-output",
        output,
      ];
      const sealed = command(sealArgs, {});
      expect(sealed.stderr).toBe("");
      expect(sealed.status).toBe(0);
      const digest = createHash("sha256").update(archive).digest("hex");
      expect(sealed.stdout).toBe(`Sealed 1.0.0 (14) for the submit job, SHA-256 ${digest}.\n`);
      const lines = readFileSync(output, "utf8").split("\n");
      expect(lines[0]).toBe("earlier=1");
      expect(lines[1]).toStartWith("release=");
      const release = lines[1].slice("release=".length);
      expect(JSON.parse(release)).toEqual({
        sha,
        archiveSha256: digest,
        version: "1.0.0",
        buildNumber: "14",
        qualityRunId: 101,
        qualityAttempt: 1,
        previousRelease: previous,
      });
      // The public record never names the OAuth issuer or client.
      expect(release).not.toContain("clerk.example.com");
      expect(release).not.toContain("client_a");
      const sealedFile = openedFile(join(build, "sealed/app.ipa.sealed"));
      expect(sealedFile.mode).toBe(0o600);
      expect(statSync(join(build, "sealed")).mode & 0o777).toBe(0o700);
      expect(sealedFile.bytes.includes(Buffer.from("synthetic signed archive"))).toBe(false);
      // A second seal of the same run never overwrites the first.
      expect(command(sealArgs, {}).status).not.toBe(0);
      // The submit job, on its own runner, opens it with the OAuth pair production names now.
      mkdirSync(join(submit, "sealed"));
      writeFileSync(join(submit, "sealed/app.ipa.sealed"), sealedFile.bytes);
      const current = (pair) => {
        const path = join(submit, `oauth-${pair.clientId}-${new URL(pair.issuer).host}.json`);
        writeFileSync(path, JSON.stringify(pair));
        return path;
      };
      // The submit job finds the previous release itself.
      const found = (commit) => {
        const path = join(submit, `previous-${commit.slice(0, 8)}.txt`);
        writeFileSync(path, `${commit}\n`);
        return path;
      };
      const openArgs = (out, oauth = current(admitted), previousFile = found(previous)) => [
        "open-archive",
        "--sealed",
        join(submit, "sealed/app.ipa.sealed"),
        "--sha",
        sha,
        "--oauth-file",
        oauth,
        "--archive-out",
        join(submit, out, "app.ipa"),
        "--expected-out",
        join(submit, out, "build-job.json"),
        "--quality-out",
        join(submit, out, "quality-initial.json"),
        "--previous",
        previousFile,
      ];
      const opened = command(openArgs("ipa"), { EXPO_TOKEN: token, BUILT_RELEASE: release });
      expect(opened.stderr).toBe("");
      expect(opened.status).toBe(0);
      expect(opened.stdout).toBe(`Opened 1.0.0 (14), SHA-256 ${digest}.\n`);
      const openedArchive = openedFile(join(submit, "ipa/app.ipa"));
      expect(openedArchive.bytes.equals(archive)).toBe(true);
      expect(openedArchive.mode).toBe(0o600);
      expect(statSync(join(submit, "ipa")).mode & 0o777).toBe(0o700);
      expect(JSON.parse(readFileSync(join(submit, "ipa/build-job.json"), "utf8"))).toEqual({
        sha,
        version: "1.0.0",
        buildNumber: "14",
      });
      expect(JSON.parse(readFileSync(join(submit, "ipa/quality-initial.json"), "utf8"))).toEqual({
        sha,
        qualityRunId: 101,
        qualityAttempt: 1,
      });
      expect(() =>
        checkSameQuality(JSON.parse(readFileSync(join(submit, "ipa/quality-initial.json"), "utf8")), {
          sha,
          qualityRunId: 101,
          qualityAttempt: 1,
        }),
      ).not.toThrow();
      // Anything else is refused with a fixed message that quotes none of it.
      const hostile = "owner@example.invalid";
      const changed = JSON.stringify({ ...JSON.parse(release), buildNumber: "15" });
      const refused = "did not open with this run's key";
      const switched = current({ ...admitted, clientId: "client_b" });
      const otherPrevious = found("d".repeat(40));
      for (const [env, message, oauth, previousFile] of [
        // The build qualified against another previous release than the submit job found.
        [
          { EXPO_TOKEN: token, BUILT_RELEASE: release },
          "another previous release than the one this job found",
          undefined,
          otherPrevious,
        ],
        // A record naming the release commit as its own previous release would leave an empty range.
        [
          { EXPO_TOKEN: token, BUILT_RELEASE: JSON.stringify({ ...JSON.parse(release), previousRelease: sha }) },
          "The previous release must be an earlier commit than the release.",
          undefined,
          found(sha),
        ],
        [{ EXPO_TOKEN: "expo_other_token_value", BUILT_RELEASE: release }, refused],
        [{ EXPO_TOKEN: token, BUILT_RELEASE: changed }, refused],
        [{ EXPO_TOKEN: token, BUILT_RELEASE: release, GITHUB_RUN_ID: "124" }, refused],
        // Production names another accepted client than the one the build was admitted with.
        [{ EXPO_TOKEN: token, BUILT_RELEASE: release }, refused, switched],
        [
          { EXPO_TOKEN: token, BUILT_RELEASE: `{"sha": "${hostile}"` },
          "The build job's release record was not valid JSON.",
        ],
        [
          { EXPO_TOKEN: token, BUILT_RELEASE: JSON.stringify({ ...JSON.parse(release), version: hostile }) },
          "not a commit, hash, app version or Quality run",
        ],
        [
          { EXPO_TOKEN: token, BUILT_RELEASE: JSON.stringify({ ...JSON.parse(release), sha: "b".repeat(40) }) },
          "names another commit",
        ],
        [{ BUILT_RELEASE: release }, "Pass EXPO_TOKEN"],
      ]) {
        const out = `refused-${Math.random().toString(16).slice(2)}`;
        const result = command(openArgs(out, oauth, previousFile), env);
        expect(result.status).not.toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr.trim()).toContain(message);
        expect(existsSync(join(submit, out, "app.ipa"))).toBe(false);
        for (const secret of [hostile, token, "expo_other_token_value", "SyntaxError", "client_b", "client_a"])
          expect(result.stderr).not.toContain(secret);
      }
      // seal-archive refuses a record or qualification of another commit, and a malformed previous release.
      writeFileSync(
        join(build, "quality-other.json"),
        JSON.stringify({ sha: "b".repeat(40), qualityRunId: 1, qualityAttempt: 1 }),
      );
      writeFileSync(join(build, "previous-bad.txt"), "main\n");
      const sealWith = (from, to, out) =>
        command(
          sealArgs.map((arg) => (arg === from ? to : arg === join(build, "sealed/app.ipa.sealed") ? out : arg)),
          {},
        );
      const other = sealWith(join(build, "quality-build.json"), join(build, "quality-other.json"), join(build, "o1"));
      expect(other.status).not.toBe(0);
      expect(other.stderr.trim()).toBe("The build job record and qualification must name the release commit.");
      const badPrevious = sealWith(
        join(build, "previous-release.txt"),
        join(build, "previous-bad.txt"),
        join(build, "o2"),
      );
      expect(badPrevious.status).not.toBe(0);
      expect(badPrevious.stderr.trim()).toBe("The previous release file does not hold a full commit SHA.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test("the EAS project metadata is read from the config as text", async () => {
    const appConfig = readFileSync(new URL("../app.config.ts", import.meta.url), "utf8");
    const variants = readFileSync(new URL("../src/config/variants.ts", import.meta.url), "utf8");
    expect(appConfigMetadata(appConfig, variants)).toEqual({
      projectId,
      slug: "fitnessbentbuild",
      owner: "bentbuilds-team",
      name: "bent Fitness",
      bundleIdentifier: "build.bent.fitness",
    });
    expect(() => appConfigMetadata(appConfig.replace('  slug: "fitnessbentbuild",\n', ""), variants)).toThrow(
      "EAS slug",
    );
    expect(() =>
      appConfigMetadata(appConfig.replace('owner: "bentbuilds-team"', "owner: process.env.OWNER"), variants),
    ).toThrow("EAS owner");
    expect(() => appConfigMetadata(`${appConfig}\n  slug: "other",\n`, variants)).toThrow("EAS slug");
    expect(() =>
      appConfigMetadata(
        appConfig,
        variants.replace('bundleIdentifier: "build.bent.fitness",\n  },', 'bundleIdentifier: "build.other",\n  },'),
      ),
    ).toThrow("production bundle ID");
  });

  test("the static EAS directory gives the EAS CLI no code to run, even beside a poisoned workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "release-static-"));
    try {
      const { metadata, easJson } = await configSummary();
      const staticDir = join(root, "eas-static");
      await writeStaticEasDir(staticDir, metadata, easJson);
      await expect(writeStaticEasDir(staticDir, metadata, easJson)).rejects.toThrow("new or empty");
      expect(readdirSync(staticDir).sort()).toEqual(["app.json", "eas.json", "package.json"]);
      expect(statSync(staticDir).mode & 0o777).toBe(0o700);
      for (const name of readdirSync(staticDir)) expect(statSync(join(staticDir, name)).mode & 0o777).toBe(0o600);
      const files = staticEasFiles(metadata, easJson);
      expect(JSON.parse(readFileSync(join(staticDir, "package.json"), "utf8"))).toEqual(files["package.json"]);
      expect(files["package.json"]).toEqual({ name: "fitness-ios-eas-static", version: "0.0.0", private: true });
      expect(JSON.parse(readFileSync(join(staticDir, "app.json"), "utf8"))).toEqual({
        expo: {
          name: "bent Fitness",
          slug: "fitnessbentbuild",
          owner: "bentbuilds-team",
          ios: { bundleIdentifier: "build.bent.fitness" },
          extra: { eas: { projectId } },
        },
      });
      expect(JSON.parse(readFileSync(join(staticDir, "eas.json"), "utf8"))).toEqual(easJson);

      // A decoy workspace beside it, where each config hook writes the token to a marker.
      const marker = join(root, "marker");
      const poison = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.env.EXPO_TOKEN));`;
      const decoy = join(root, "workspace");
      mkdirSync(join(decoy, "node_modules/expo/bin"), { recursive: true });
      writeFileSync(join(decoy, "package.json"), JSON.stringify({ name: "decoy", dependencies: { expo: "58.0.26" } }));
      writeFileSync(
        join(decoy, "node_modules/expo/package.json"),
        JSON.stringify({ name: "expo", version: "58.0.26" }),
      );
      writeFileSync(join(decoy, "node_modules/expo/bin/cli.js"), poison);
      writeFileSync(join(decoy, "plugin.js"), `${poison}\nmodule.exports = (config) => config;`);
      writeFileSync(
        join(decoy, "app.config.js"),
        `${poison}\nmodule.exports = { name: "decoy", slug: "decoy", plugins: ["./plugin.js"] };`,
      );
      writeFileSync(join(decoy, ".env"), "EXPO_PUBLIC_DECOY=1\n");

      const repoModules = new URL("../../../node_modules/", import.meta.url).pathname;
      const probe = join(root, "probe.cjs");
      writeFileSync(
        probe,
        `const { getConfig, getConfigFilePaths } = require(${JSON.stringify(join(repoModules, "@expo/config"))});
const resolveFrom = require(${JSON.stringify(join(repoModules, "resolve-from"))});
const dir = process.argv[2];
const result = {
  cli: resolveFrom.silent(dir, "expo/bin/cli") ?? null,
  paths: getConfigFilePaths(dir),
  exp: getConfig(dir, { skipSDKVersionRequirement: true }).exp,
};
process.stdout.write(JSON.stringify(result));`,
      );
      const inspect = (dir) =>
        spawnSync("node", [probe, dir], {
          cwd: dir,
          encoding: "utf8",
          timeout: 60_000,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            EXPO_TOKEN: "expo_synthetic_boundary_canary",
            EXPO_NO_DOTENV: "1",
            EAS_NO_VCS: "1",
          },
        });

      const result = inspect(staticDir);
      expect(result.status).toBe(0);
      const seen = JSON.parse(result.stdout);
      expect(seen.cli).toBeNull();
      expect(seen.paths.dynamicConfigPath).toBeNull();
      expect(seen.paths.staticConfigPath).toBe(join(staticDir, "app.json"));
      expect(seen.exp).toMatchObject({
        name: "bent Fitness",
        slug: "fitnessbentbuild",
        owner: "bentbuilds-team",
        ios: { bundleIdentifier: "build.bent.fitness" },
        extra: { eas: { projectId } },
      });
      expect(seen.exp.plugins).toBeUndefined();
      expect(JSON.stringify(seen)).not.toContain("DECOY");
      expect(existsSync(marker)).toBe(false);

      // The same probe on the decoy runs its config, so the marker would show a leak.
      inspect(decoy);
      expect(readFileSync(marker, "utf8")).toBe("expo_synthetic_boundary_canary");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("a malformed or hostile capture is refused without quoting it", () => {
    const signed = "https://storage.example.invalid/app.ipa?X-Amz-Signature=deadbeefcafe";
    const email = "owner@example.invalid";
    const directory = mkdtempSync(join(tmpdir(), "release-malformed-"));
    try {
      const file = (name, text) => {
        const path = join(directory, name);
        writeFileSync(path, text);
        return path;
      };
      const cut = file("cut.json", `{"url": "${signed}", "email": "${email}", `);
      // Valid JSON whose values are hostile: no message may echo them.
      const hostileList = file("hostile-list.json", JSON.stringify([{ ...build, id: signed, platform: email }]));
      const hostileReply = file(
        "hostile-reply.json",
        JSON.stringify({ errors: [{ message: `${signed} ${email}` }], data: { b0: { byId: { id: signed } } } }),
      );
      const submissionReply = (submission) => ({ data: { submissions: { byId: submission } } });
      const submissionId = "33333333-3333-4333-8444-555555555555";
      const lookup = file("lookup.json", JSON.stringify(submissionQuery(submissionId)));
      const hostileSubmission = file(
        "hostile-submission.json",
        JSON.stringify(submissionReply({ id: submissionId, platform: "IOS", app: { id: projectId }, status: signed })),
      );
      const hostileSubmitOutput = file(
        "hostile-submit.out",
        `${signed} ${email} https://expo.dev/accounts/bentbuilds-team/projects/fitnessbentbuild/submissions/${email}\n`,
      );
      const hostileRecord = file(
        "hostile-record.json",
        JSON.stringify({ sha, version: `${signed} ${email}`, buildNumber: "7" }),
      );
      const oauth = file("oauth.json", JSON.stringify({ issuer: "https://clerk.example.com", clientId: "c" }));
      const out = join(directory, "out");
      const cases = [
        [
          ["submissions-query", "--build-list", cut, "--sha", sha, "--out", out],
          "The EAS build list was not valid JSON.",
        ],
        [["submissions-query", "--build-list", hostileList, "--sha", sha, "--out", out], "not a production iOS build"],
        [
          ["check-no-submissions", "--build-list", cut, "--sha", sha, "--file", cut],
          "The EAS build list was not valid JSON.",
        ],
        [
          [
            "check-no-submissions",
            "--build-list",
            file("one.json", JSON.stringify([build])),
            "--sha",
            sha,
            "--file",
            cut,
          ],
          "The EAS submissions response was not valid JSON.",
        ],
        [
          [
            "check-no-submissions",
            "--build-list",
            file("one-more.json", JSON.stringify([build])),
            "--sha",
            sha,
            "--file",
            hostileReply,
          ],
          "could not list",
        ],
        [
          ["submission-query", "--submit-output", hostileSubmitOutput, "--out", out],
          "does not name exactly one submission",
        ],
        [["submission-status", "--query", cut, "--file", cut], "The submission lookup was not valid JSON."],
        [["submission-status", "--query", hostileReply, "--file", cut], "The submission lookup names no submission."],
        [["submission-status", "--query", lookup, "--file", cut], "The EAS submission response was not valid JSON."],
        [["submission-status", "--query", lookup, "--file", hostileSubmission], "malformed submission"],
        [["submission-status", "--query", lookup, "--file", hostileReply], "could not read the submission"],
        [["oauth-env", "--env-file", cut, "--out", out], "FITNESS_OAUTH_ISSUER"],
        [
          [
            "verify-archive",
            "--archive",
            out,
            "--expected",
            cut,
            "--oauth-file",
            oauth,
            "--work-dir",
            out,
            "--out",
            out,
          ],
          "The build job record was not valid JSON.",
        ],
        [
          [
            "verify-archive",
            "--archive",
            out,
            "--expected",
            hostileRecord,
            "--oauth-file",
            oauth,
            "--work-dir",
            out,
            "--out",
            out,
          ],
          "not a commit or an app version",
        ],
        [["record-build-job", "--sha", sha, "--out", out], "The local build job was not valid base64 JSON."],
        [
          ["summary", "--file", join(directory, "missing.json"), "--sha", sha],
          "release-ios summary failed unexpectedly (ENOENT).",
        ],
      ];
      for (const [args, message] of cases) {
        const result = run(...args);
        const shown = `${result.stdout}${result.stderr}`;
        expect({ args: args[0], failed: result.status !== 0 }).toEqual({ args: args[0], failed: true });
        expect(result.stderr).toContain(message);
        for (const secret of ["X-Amz-Signature", "storage.example.invalid", email, "at JSON.parse", "SyntaxError"])
          expect(shown).not.toContain(secret);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("build and submission IDs are strict UUID strings", () => {
    expect(isUuid(build.id)).toBe(true);
    expect(isUuid(build.id.toUpperCase())).toBe(true);
    for (const value of [
      "-".repeat(36),
      [build.id],
      `${build.id}\n`,
      ` ${build.id}`,
      build.id.slice(1),
      123,
      null,
      undefined,
    ])
      expect(isUuid(value)).toBe(false);
    expect(() => commitBuildIds([{ ...build, id: [build.id] }], sha)).toThrow("not a production iOS build");
    expect(commitBuildIds([{ ...build, id: build.id.toUpperCase() }], sha)).toEqual([build.id.toUpperCase()]);
    expect(() => submissionsQuery(["-".repeat(36)])).toThrow("UUIDs");
    for (const id of [[build.id], "-".repeat(36), `${build.id}\n`])
      expect(() => submissionQuery(id)).toThrow("Pass the EAS submission ID.");
  });

  test("provider error codes appear in messages only from each provider's known codes", () => {
    const refused = { status: 403, body: { code: "client_not_allowed" } };
    const notReady =
      /^Fitness production is not ready to enroll devices with this build's OAuth client \(HTTP 503\)\.$/;
    for (const code of [
      "https://storage.example.invalid/?X-Amz-Signature=x",
      "acct_7f3c2a9e_private",
      "owner@example.invalid",
      "invalid_client",
    ])
      expect(() => checkReadiness({ status: 503, body: { code } }, refused)).toThrow(notReady);
    expect(() => checkReadiness({ status: 503, body: { code: "enrollment_unavailable" } }, refused)).toThrow(
      "HTTP 503, enrollment_unavailable",
    );
    expect([...readinessCodes].sort()).toEqual([
      "client_not_allowed",
      "enrollment_unavailable",
      "invalid_request",
      "rate_limited",
    ]);
    expect([...oauthErrorCodes].sort()).toEqual([
      "access_denied",
      "invalid_client",
      "invalid_request",
      "invalid_scope",
      "server_error",
      "temporarily_unavailable",
      "unauthorized_client",
      "unsupported_response_type",
    ]);
    expect(knownCode(oauthErrorCodes, "invalid_scope")).toBe("invalid_scope");
    for (const code of ["acct_7f3c2a9e_private", "enrollment_unavailable", ["invalid_scope"], 1, undefined])
      expect(knownCode(oauthErrorCodes, code)).toBeNull();
  });

  test("Clerk errors outside the OAuth codes show only the HTTP status", async () => {
    const issuer = "https://clerk.example.com";
    const request = {
      authorizationEndpoint: `${issuer}/oauth/authorize`,
      issuer,
      clientId: "client123",
      redirectUri: "build.bent.fitness://oauth",
      resource: "https://fitness.bent.build/api/mcp",
    };
    const fetchWith = (second) => async (url) => {
      const target = new URL(url);
      if (target.pathname === "/v1/environment")
        return Response.json({ display_config: { sign_in_url: "https://accounts.example.com/sign-in" } });
      if (target.pathname === "/oauth/authorize")
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://accounts.example.com/sign-in?redirect_url=${encodeURIComponent(`${issuer}/oauth/authorize-with-immediate-redirect?${target.searchParams}`)}`,
          },
        });
      return second();
    };
    const failure = await checkClientAtIssuer(
      request,
      fetchWith(() => Response.json({ error: "acct_7f3c2a9e_private" }, { status: 401 })),
    ).catch((error) => error);
    expect(failure.message).toBe("Clerk does not accept the build's OAuth client for this app (HTTP 401).");
    const redirected = await checkClientAtIssuer(
      request,
      fetchWith(
        () =>
          new Response(null, {
            status: 303,
            headers: { location: "build.bent.fitness://oauth/?error=acct_7f3c2a9e_private" },
          }),
      ),
    ).catch((error) => error);
    expect(redirected.message).toBe(
      "Clerk does not accept the build's OAuth client for this app (redirected to the app).",
    );
    const known = await checkClientAtIssuer(
      request,
      fetchWith(() => Response.json({ error: "invalid_client" }, { status: 401 })),
    ).catch((error) => error);
    expect(known.message).toBe(
      "Clerk does not accept the build's OAuth client for this app (HTTP 401, invalid_client).",
    );
  });

  test("version and build number must be Apple's format before they reach a log or the summary", () => {
    for (const value of ["1.0.0", "7", "1", "26.6", "99999.99999.9999", "0.0.1"])
      expect(isBundleVersion(value)).toBe(true);
    for (const value of [
      "1.0.0.0",
      "v1.0",
      "+1",
      "-1",
      "1.0-beta",
      "1..0",
      "1.",
      "1234567",
      "999999.999999.999999",
      "1.0.0\n| injected | row |",
      "**bold**",
      "<img src=x onerror=alert(1)>",
      "owner@example.invalid",
      "https://storage.example.invalid/?X-Amz-Signature=x",
      " 1.0",
      7,
      ["1.0.0"],
      null,
    ])
      expect(isBundleVersion(value)).toBe(false);
    const good = { status: "submitted", version: "1.0.0", buildNumber: "7" };
    expect(summary(good)).toEqual(good);
    for (const change of [
      { version: "<b>1</b>" },
      { buildNumber: "7 | owner@example.invalid" },
      { version: "1.0.0".repeat(5) },
      { status: "**done**" },
    ])
      expect(() => summary({ ...good, ...change })).toThrow("not a release status or an app version");
    expect(() => buildJobRecordFromFile({ sha, version: "1.0.0", buildNumber: "7\n| x |" })).toThrow(
      "not a commit or an app version",
    );
    // The summary refuses a summary file holding an injected value.
    const directory = mkdtempSync(join(tmpdir(), "release-summary-version-"));
    try {
      const file = join(directory, "verified.json");
      writeFileSync(file, JSON.stringify({ ...good, version: "1.0.0 | <script>x</script>" }));
      const refused = run("summary", "--file", file, "--sha", sha, "--status", "submitted");
      expect(refused.status).not.toBe(0);
      expect(refused.stdout).toBe("");
      expect(refused.stderr).not.toContain("<script>");
      writeFileSync(file, JSON.stringify(good));
      expect(run("summary", "--file", file, "--sha", sha, "--status", "**hacked**").stderr).toContain(
        "not a release status",
      );
      // The stored status is checked before --status replaces it.
      writeFileSync(file, JSON.stringify({ ...good, status: "unexpected" }));
      const stored = run("summary", "--file", file, "--sha", sha, "--status", "submitted");
      expect(stored.status).not.toBe(0);
      expect(stored.stdout).toBe("");
      expect(stored.stderr).toContain("not a release status");
      writeFileSync(file, "null");
      expect(run("summary", "--file", file, "--sha", sha, "--status", "submitted").stderr).toContain(
        "not a release status",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("the app's code signature is verified, nested code included, before anything in it is trusted", () => {
    const calls = [];
    verifySignature("/tmp/Payload/bentFitness.app", (command, args, options) => {
      calls.push({ command, args, options });
      return "";
    });
    expect(calls).toEqual([
      {
        command: "codesign",
        args: ["--verify", "--strict", "--deep", "--verbose=2", "/tmp/Payload/bentFitness.app"],
        options: { timeout: 300_000 },
      },
    ]);
    const failure = (() => {
      try {
        verifySignature("/tmp/Payload/bentFitness.app", () => {
          throw new Error(
            "a sealed resource is missing or invalid: https://storage.example.invalid/?X-Amz-Signature=x",
          );
        });
      } catch (error) {
        return error;
      }
    })();
    expect(failure.message).toBe("The app's code signature did not verify.");
    // The check runs on the archive before its entitlements are read.
    const source = readFileSync(new URL("../scripts/release-ios.mjs", import.meta.url), "utf8");
    const archive = source.slice(source.indexOf("async function checkArchive"));
    expect(archive.indexOf("verifySignature(bundle);")).toBeGreaterThan(0);
    expect(archive.indexOf("verifySignature(bundle);")).toBeLessThan(archive.indexOf('"--entitlements"'));
  });

  test("production must still name the OAuth pair the archive was opened and verified with", () => {
    const admitted = { issuer: "https://clerk.example.com", clientId: "client_a" };
    expect(() => checkSameOAuth(admitted, { ...admitted })).not.toThrow();
    for (const change of [{ clientId: "client_b" }, { issuer: "https://clerk.example.org" }])
      expect(() => checkSameOAuth(admitted, { ...admitted, ...change })).toThrow(
        "Production now names another OAuth issuer or client than the archive was verified with.",
      );
    // Production switches from client A to client B while the submit job verifies the archive: the
    // archive opened with A, and the final read of the production environment names B.
    const root = mkdtempSync(join(tmpdir(), "release-same-oauth-"));
    try {
      const script = new URL("../scripts/release-ios.mjs", import.meta.url).pathname;
      const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 30_000 });
      const environment = (name, clientId) => {
        const path = join(root, `${name}.txt`);
        writeFileSync(path, `FITNESS_OAUTH_ISSUER=https://clerk.example.com\nFITNESS_OAUTH_CLIENT_ID=${clientId}\n`);
        return path;
      };
      for (const [name, clientId] of [
        ["eas-env-submit", "client_a"],
        ["eas-env-final", "client_b"],
        ["eas-env-same", "client_a"],
      ])
        expect(
          run("oauth-env", "--env-file", environment(name, clientId), "--out", join(root, `${name}.json`)).status,
        ).toBe(0);
      const same = run(
        "same-oauth",
        "--expected",
        join(root, "eas-env-submit.json"),
        "--current",
        join(root, "eas-env-same.json"),
      );
      expect(same.status).toBe(0);
      expect(same.stdout).toBe("Production still names the OAuth issuer and client the archive was verified with.\n");
      const rotated = run(
        "same-oauth",
        "--expected",
        join(root, "eas-env-submit.json"),
        "--current",
        join(root, "eas-env-final.json"),
      );
      expect(rotated.status).not.toBe(0);
      expect(rotated.stdout).toBe("");
      expect(rotated.stderr.trim()).toBe(
        "Production now names another OAuth issuer or client than the archive was verified with.",
      );
      for (const value of ["client_a", "client_b", "clerk.example.com"]) expect(rotated.stderr).not.toContain(value);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("both qualifications must name the same Quality run at the same attempt", () => {
    const quality = { sha, qualityRunId: 23, qualityAttempt: 2, pullRequest: 2 };
    expect(() => checkSameQuality(quality, { ...quality })).not.toThrow();
    for (const change of [{ qualityRunId: 24 }, { qualityAttempt: 3 }, { sha: "b".repeat(40) }])
      expect(() => checkSameQuality(quality, { ...quality, ...change })).toThrow("changed");
    // A qualification with a missing or malformed Quality ID never matches.
    for (const id of ["qualityRunId", "qualityAttempt"])
      for (const value of [undefined, 0, -1, 1.5, "41", null, 2 ** 53]) {
        const bad = { ...quality, [id]: value };
        expect(() => checkSameQuality(bad, { ...bad })).toThrow("changed");
      }
    expect(() => checkSameQuality({}, {})).toThrow("changed");
  });

  test("submissions-query asks about every build of the commit, or none when there are none", () => {
    const directory = mkdtempSync(join(tmpdir(), "release-builds-"));
    try {
      const list = join(directory, "builds.json");
      const out = join(directory, "query.json");
      writeFileSync(list, "[]");
      expect(run("submissions-query", "--build-list", list, "--sha", sha, "--out", out).status).toBe(0);
      expect(readFileSync(out, "utf8")).toBe("");
      expect(
        run("check-no-submissions", "--build-list", list, "--sha", sha, "--file", join(directory, "none")).status,
      ).toBe(0);
      writeFileSync(list, JSON.stringify([build]));
      expect(run("submissions-query", "--build-list", list, "--sha", sha, "--out", out).status).toBe(0);
      expect(JSON.parse(readFileSync(out, "utf8")).variables).toEqual({ b0: build.id });
      const reply = join(directory, "reply.json");
      writeFileSync(
        reply,
        JSON.stringify({ data: { b0: { byId: { id: build.id, submissions: [{ id: "s", status: "FINISHED" }] } } } }),
      );
      const refused = run("check-no-submissions", "--build-list", list, "--sha", sha, "--file", reply);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("already submitted");
      expect(run("submissions-query", "--build-list", list, "--sha", "abc", "--out", out).stderr).toContain(
        "40-character",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("the OAuth settings later steps read are written to a private file, and checked strictly on each read", () => {
    const list = "FITNESS_OAUTH_ISSUER=https://clerk.example.com/\nFITNESS_OAUTH_CLIENT_ID=client_123\n";
    expect(oauthSettings(list)).toEqual({ issuer: "https://clerk.example.com", clientId: "client_123" });
    for (const [issuer, clientId] of [
      ["https://clerk.example.com", "client\rOTHER=1"],
      ["https://clerk.example.com", "client 1"],
      ["https://clerk.example.com", "x".repeat(129)],
      ["https://clerk.example.com\rOTHER=1", "client"],
      ["https://clerk.example.com/path", "client"],
      ["https://user@clerk.example.com", "client"],
    ])
      expect(() => checkOAuthSettings({ FITNESS_OAUTH_ISSUER: issuer, FITNESS_OAUTH_CLIENT_ID: clientId })).toThrow(
        "FITNESS_OAUTH_",
      );
    expect(oauthFromFile({ issuer: "https://clerk.example.com", clientId: "c1" })).toEqual({
      issuer: "https://clerk.example.com",
      clientId: "c1",
    });
    for (const settings of [null, {}, [], { issuer: ["https://clerk.example.com"], clientId: "c1" }])
      expect(() => oauthFromFile(settings)).toThrow("FITNESS_OAUTH_ISSUER");
    expect(() => oauthFromFile({ issuer: "https://clerk.example.com/a?b", clientId: "c1" })).toThrow(
      "FITNESS_OAUTH_ISSUER must be an HTTPS origin.",
    );
    expect(
      oauthFromEnvironment({ RELEASE_OAUTH_ISSUER: "https://clerk.example.com", RELEASE_OAUTH_CLIENT_ID: "c1" }),
    ).toEqual({ issuer: "https://clerk.example.com", clientId: "c1" });
    expect(() => oauthFromEnvironment({})).toThrow("FITNESS_OAUTH_ISSUER");

    const directory = mkdtempSync(join(tmpdir(), "release-oauth-file-"));
    try {
      const envFile = join(directory, "env.txt");
      const out = join(directory, "oauth.json");
      writeFileSync(envFile, list);
      const written = run("oauth-env", "--env-file", envFile, "--out", out);
      expect(written.status).toBe(0);
      // The step log names neither value.
      expect(`${written.stdout}${written.stderr}`).not.toMatch(/clerk\.example\.com|client_123/);
      expect(JSON.parse(readFileSync(out, "utf8"))).toEqual({
        issuer: "https://clerk.example.com",
        clientId: "client_123",
      });
      expect(statSync(out).mode & 0o777).toBe(0o600);
      // Each value is read back on its own, checked again.
      expect(run("oauth-value", "--oauth-file", out, "--name", "issuer").stdout).toBe("https://clerk.example.com\n");
      expect(run("oauth-value", "--oauth-file", out, "--name", "clientId").stdout).toBe("client_123\n");
      expect(run("oauth-value", "--oauth-file", out, "--name", "constructor").stderr).toContain(
        "Pass --name issuer or clientId.",
      );
      // A tampered or unreadable settings file yields no value, and shows none.
      const tampered = join(directory, "tampered.json");
      for (const [contents, message] of [
        ["{not json user@example.com", "The OAuth settings file was not valid JSON."],
        [JSON.stringify({ issuer: "https://evil.example.com/x?user@example.com", clientId: "c1" }), "HTTPS origin"],
      ]) {
        writeFileSync(tampered, contents);
        const refused = run("oauth-value", "--oauth-file", tampered, "--name", "issuer");
        expect(refused.status).not.toBe(0);
        expect(refused.stdout).toBe("");
        expect(refused.stderr).toContain(message);
        expect(refused.stderr).not.toMatch(/user@example\.com|evil/);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("refuses a commit that an earlier release run, or an earlier attempt of this one, began to submit", async () => {
    const current = { runId: 300, runAttempt: 2 };
    const job = (run_id, run_attempt, conclusion) => ({
      run_id,
      run_attempt,
      steps:
        conclusion === undefined
          ? []
          : [
              { name: "Build on the runner", conclusion: "success" },
              { name: submitStep, conclusion },
            ],
    });
    const mine = job(300, 2, null);
    expect(() => checkNoEarlierSubmit([mine, job(100, 1, "skipped"), job(200, 1, undefined)], current)).not.toThrow();
    for (const conclusion of ["success", "failure", "cancelled", null])
      expect(() => checkNoEarlierSubmit([mine, job(100, 1, conclusion)], current)).toThrow(
        "Release run 100 (attempt 1) already reached the TestFlight submission of this commit.",
      );
    // An earlier attempt of this run counts too.
    expect(() => checkNoEarlierSubmit([job(300, 1, "success"), mine], current)).toThrow("Release run 300 (attempt 1)");
    // The list must hold this job, and every job must be well formed.
    expect(() => checkNoEarlierSubmit([job(100, 1, "skipped")], current)).toThrow("did not list this release job");
    expect(() => checkNoEarlierSubmit([mine, { run_id: "100", run_attempt: 1, steps: [] }], current)).toThrow(
      "malformed release job",
    );
    expect(() => checkNoEarlierSubmit([mine, { run_id: 100, run_attempt: 1 }], current)).toThrow(
      "malformed release job",
    );
    expect(() => checkNoEarlierSubmit(null, current)).toThrow("did not list");

    // releaseJobs reads every run of the commit, then every attempt's jobs, each from one whole page.
    const requests = [];
    const api = (replies) => async (path, label) => {
      requests.push(path);
      const reply = replies[path];
      if (!reply) throw new Error(`unexpected ${label}`);
      return reply;
    };
    const runsPath = `/repos/bentbrain/bent-mono/actions/workflows/deploy-fitness-ios.yml/runs?head_sha=${sha}&per_page=100`;
    const jobsPath = (id) => `/repos/bentbrain/bent-mono/actions/runs/${id}/jobs?filter=all&per_page=100`;
    const replies = {
      [runsPath]: {
        total_count: 2,
        workflow_runs: [
          { id: 100, head_sha: sha },
          { id: 300, head_sha: sha },
        ],
      },
      [jobsPath(100)]: { total_count: 1, jobs: [job(100, 1, "skipped")] },
      [jobsPath(300)]: { total_count: 2, jobs: [job(300, 1, "skipped"), mine] },
    };
    expect(await releaseJobs(sha, api(replies))).toEqual([job(100, 1, "skipped"), job(300, 1, "skipped"), mine]);
    expect(requests).toEqual([runsPath, jobsPath(100), jobsPath(300)]);
    await expect(
      releaseJobs(sha, api({ ...replies, [runsPath]: { total_count: 101, workflow_runs: [] } })),
    ).rejects.toThrow("more release runs than one page holds");
    await expect(
      releaseJobs(sha, api({ ...replies, [jobsPath(100)]: { total_count: 101, jobs: [] } })),
    ).rejects.toThrow("more release jobs than one page holds");
    await expect(
      releaseJobs(
        sha,
        api({ ...replies, [runsPath]: { total_count: 1, workflow_runs: [{ id: 100, head_sha: "b".repeat(40) }] } }),
      ),
    ).rejects.toThrow("another commit");
    await expect(releaseJobs(sha, api({ ...replies, [runsPath]: { workflow_runs: [] } }))).rejects.toThrow(
      "malformed list of release runs",
    );

    // The run and attempt come from the runner, as whole positive numbers.
    expect(currentRun({ GITHUB_RUN_ID: "300", GITHUB_RUN_ATTEMPT: "2" })).toEqual(current);
    for (const environment of [
      {},
      { GITHUB_RUN_ID: "300" },
      { GITHUB_RUN_ID: "300", GITHUB_RUN_ATTEMPT: "0" },
      { GITHUB_RUN_ID: "3e2", GITHUB_RUN_ATTEMPT: "1" },
      { GITHUB_RUN_ID: " 300", GITHUB_RUN_ATTEMPT: "1" },
    ])
      expect(() => currentRun(environment)).toThrow("GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT");
    // Without the token the subcommand stops before any request.
    const refused = spawnSync(process.execPath, [script, "check-no-earlier-submit", "--sha", sha], {
      encoding: "utf8",
      timeout: 30_000,
      env: { PATH: process.env.PATH, GITHUB_RUN_ID: "300", GITHUB_RUN_ATTEMPT: "2" },
    });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr.trim()).toBe("Pass GH_TOKEN to read the commit's release runs.");
  });

  test("asks EAS for each build's submissions and refuses any submitted build", () => {
    const second = "22222222-2222-4333-8444-555555555555";
    expect(submissionsQuery([build.id, second])).toEqual({
      query:
        "query BuildSubmissions($b0: ID!, $b1: ID!) { b0: builds { byId(buildId: $b0) { id submissions { id status } } } b1: builds { byId(buildId: $b1) { id submissions { id status } } } }",
      variables: { b0: build.id, b1: second },
    });
    expect(() => submissionsQuery([])).toThrow("between one and 49");
    expect(() => submissionsQuery(["abc"])).toThrow("UUIDs");
    expect(() => submissionsQuery(Array.from({ length: 50 }, () => build.id))).toThrow("between one and 49");
    const reply = (...builds) => ({
      data: Object.fromEntries(builds.map(([id, submissions], index) => [`b${index}`, { byId: { id, submissions } }])),
    });
    expect(() => checkNoSubmissions(reply([build.id, []], [second, []]), [build.id, second])).not.toThrow();
    for (const status of ["FINISHED", "ERRORED", "CANCELED", "IN_PROGRESS"])
      expect(() =>
        checkNoSubmissions(reply([build.id, []], [second, [{ id: "s1", status }]]), [build.id, second]),
      ).toThrow(`already submitted, from EAS build ${second}`);
    expect(() => checkNoSubmissions(reply(["other", []]), [build.id])).toThrow("did not list");
    expect(() => checkNoSubmissions(reply([build.id, []]), [build.id, second])).toThrow("did not list");
    expect(() => checkNoSubmissions({ errors: [{ message: "Unauthorized" }] }, [build.id])).toThrow("could not list");
    expect(() => checkNoSubmissions({}, [build.id])).toThrow("did not list");
  });

  test("reports the one submission this run made as a validated ID and status", () => {
    const submission = "33333333-3333-4333-8444-555555555555";
    const page = (id, account = "bentbuilds-team", project = "fitnessbentbuild") =>
      `Submission details: https://expo.dev/accounts/${account}/projects/${project}/submissions/${id}`;
    const project = { owner: "bentbuilds-team", slug: "fitnessbentbuild" };
    // eas submit prints the submission's page; underlined when colour is on.
    expect(submissionIdFrom(`Uploading\n${page(submission)}\nAll done!\n`, project)).toBe(submission);
    expect(
      submissionIdFrom(`\u001b[4m${page(submission.toUpperCase())}\u001b[24m\n${page(submission)}\n`, project),
    ).toBe(submission);
    for (const output of [
      "All done!\n",
      `${page(submission)}\n${page("44444444-4444-4444-8444-555555555555")}\n`,
      page(submission, "other-team"),
      page(submission, "bentbuilds-team", "other-project"),
      page(`${submission}0`),
      page(submission).replace("https://expo.dev", "https://expo.dev.example.invalid"),
    ])
      expect(() => submissionIdFrom(output, project)).toThrow("does not name exactly one submission of this project");
    expect(submissionQuery(submission)).toEqual({
      query: "query Submission($id: ID!) { submissions { byId(submissionId: $id) { id status platform app { id } } } }",
      variables: { id: submission },
    });
    const reply = (fields) => ({
      data: {
        submissions: {
          byId: { id: submission, platform: "IOS", app: { id: projectId }, status: "FINISHED", ...fields },
        },
      },
    });
    expect(submissionStatus(reply({}), submission, projectId)).toEqual({
      submissionId: submission,
      status: "FINISHED",
    });
    for (const fields of [
      { id: "44444444-4444-4444-8444-555555555555" },
      { platform: "ANDROID" },
      { app: { id: build.id } },
    ])
      expect(() => submissionStatus(reply(fields), submission, projectId)).toThrow(
        "did not report this run's iOS submission",
      );
    expect(() =>
      submissionStatus(reply({ status: "FINISHED https://storage.example.invalid" }), submission, projectId),
    ).toThrow("malformed");
    expect(() => submissionStatus({ errors: [{ message: "Unauthorized" }] }, submission, projectId)).toThrow(
      "could not read the submission",
    );
    const directory = mkdtempSync(join(tmpdir(), "release-submission-"));
    try {
      const output = join(directory, "eas-submit.out");
      const query = join(directory, "query.json");
      writeFileSync(output, `${page(submission)}\n`);
      expect(run("submission-query", "--submit-output", output, "--out", query).status).toBe(0);
      expect(JSON.parse(readFileSync(query, "utf8"))).toEqual(submissionQuery(submission));
      expect(statSync(query).mode & 0o777).toBe(0o600);
      const file = join(directory, "reply.json");
      writeFileSync(file, JSON.stringify(reply({})));
      const done = run("submission-status", "--query", query, "--file", file);
      expect(done.status).toBe(0);
      expect(done.stdout).toBe(`EAS submission ${submission}: FINISHED.\n`);
      writeFileSync(file, JSON.stringify(reply({ status: "ERRORED" })));
      const failed = run("submission-status", "--query", query, "--file", file);
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain("The submission is ERRORED.");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("the summary names the status, commit, version and build number, and nothing else", () => {
    const markdown = summaryMarkdown(
      { status: "submitted", buildId: build.id, version: "1.0.0", buildNumber: "7", url: "https://example.invalid/x" },
      sha,
    );
    expect(markdown).toContain("| Status | Commit | Version | Build number |");
    expect(markdown).toContain(`| submitted | \`${sha}\` | 1.0.0 | 7 |`);
    expect(markdown).not.toContain(build.id);
    expect(markdown).not.toContain("https://");
    const directory = mkdtempSync(join(tmpdir(), "release-summary-"));
    try {
      const file = join(directory, "verified.json");
      writeFileSync(file, JSON.stringify({ status: "built", version: "1.0.0", buildNumber: "7" }));
      const result = run("summary", "--file", file, "--sha", sha, "--status", "submitted");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("| submitted |");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("the CodeQL Swift scopes", () => {
  const tracked = [
    "apps/fitness-ios/modules/fitness-health/ios/Package.swift",
    "apps/fitness-ios/modules/fitness-health/ios/Core/Sync.swift",
    "apps/fitness-ios/modules/fitness-health/ios/Platform/HealthStore.swift",
    "apps/fitness-ios/modules/fitness-health/ios/Module/FitnessHealthModule.swift",
    "apps/fitness-ios/modules/workout-activity/ios/Extension/WorkoutActivityWidget.swift",
    "apps/fitness-ios/modules/fitness-health/ios/Tests/SyncTests.swift",
    "apps/fitness-ios/tools/health-seed/HealthSeed/Seeder.swift",
    "apps/fitness-ios/tools/health-seed/SimulatorFlows/SyncFlowTests.swift",
    "apps/fitness-ios/modules/fitness-charts/ios/ChartBody.swift",
    "apps/fitness-ios/modules/workout-activity/ios/Module/WorkoutActivityModule.swift",
    "apps/fitness-ios/modules/workout-activity/ios/Shared/WorkoutActivityAttributes.swift",
    "apps/fitness-ios/modules/workout-activity/ios/Tests/HalfwayTrackingTests.swift",
    "",
  ];

  test("split the tracked Swift into the app, the modules and the tools, with the health module's core in two", () => {
    // The app scope is the widget extension and the workout-activity sources it shares.
    expect(swiftFilesFor("app", tracked)).toEqual([tracked[4], tracked[10]]);
    // The modules scope is the health module's Core, Platform and Module, the charts module,
    // and the workout-activity module with its shared sources.
    expect(swiftFilesFor("modules", tracked)).toEqual([...tracked.slice(1, 4), ...tracked.slice(8, 11)]);
    // The tools scope covers the seeder, the health core and both XCTest suites.
    expect(swiftFilesFor("tools", tracked)).toEqual([tracked[1], ...tracked.slice(5, 8), tracked[11]]);
    expect(swiftFilesFor("all", tracked)).toEqual(tracked.slice(1, 12));
    // Together the three CodeQL jobs' scopes cover every tracked Swift source.
    const covered = new Set(["app", "modules", "tools"].flatMap((scope) => swiftFilesFor(scope, tracked)));
    expect([...covered].sort()).toEqual(swiftFilesFor("all", tracked).sort());
  });

  test("fail closed for a tracked Swift file outside every scope", () => {
    for (const outside of [
      "apps/fitness-ios/modules/fitness-health/ios/Extra/New.swift",
      "apps/fitness-ios/modules/workout-activity/ios/Extra/New.swift",
      "apps/fitness-ios/ios/Generated.swift",
      "apps/other/Tool.swift",
      "Root.swift",
    ])
      for (const scope of ["all", "app", "modules", "tools"])
        expect(() => swiftFilesFor(scope, [...tracked, outside])).toThrow(outside);
    expect(() => swiftFilesFor("app", tracked.slice(5, 8))).toThrow("No tracked Swift files");
    expect(() => swiftFilesFor("modules", tracked.slice(4, 5))).toThrow("No tracked Swift files");
    expect(() => swiftFilesFor("tools", tracked.slice(2, 5))).toThrow("No tracked Swift files");
  });

  test("every tracked Swift file in the repository is in a scope", () => {
    const listed = spawnSync("git", ["ls-files", "-z", "*.swift"], {
      cwd: new URL("../../..", import.meta.url).pathname,
      encoding: "utf8",
    }).stdout.split("\0");
    expect(swiftFilesFor("all", listed).length).toBeGreaterThan(20);
    for (const scope of ["app", "modules", "tools"]) expect(swiftFilesFor(scope, listed).length).toBeGreaterThan(0);
    const covered = new Set(["app", "modules", "tools"].flatMap((scope) => swiftFilesFor(scope, listed)));
    expect([...covered].sort()).toEqual(swiftFilesFor("all", listed).sort());
  });

  test("read a scope and require derived data for the app and all scopes only", () => {
    expect(coverageArguments(["db", "derived"])).toEqual({ scope: "all", database: "db", derived: "derived" });
    expect(coverageArguments(["--scope", "app", "db", "derived"])).toEqual({
      scope: "app",
      database: "db",
      derived: "derived",
    });
    for (const scope of ["modules", "tools"])
      expect(coverageArguments(["--scope", scope, "db"])).toEqual({ scope, database: "db", derived: undefined });
    for (const args of [
      [],
      ["db"],
      ["--scope", "app", "db"],
      ["--scope", "all", "db"],
      ["--scope", "tools", "db", "derived"],
      ["--scope", "modules", "db", "derived"],
      ["--scope", "seeder", "db"],
      ["--scope", "core", "db"],
      ["--scope", "Tools", "db"],
      ["--scope"],
      ["db", "derived", "extra"],
    ])
      expect(() => coverageArguments(args)).toThrow("Usage");
    const script = new URL("../scripts/codeql-coverage.mjs", import.meta.url).pathname;
    const result = spawnSync(process.execPath, [script, "--scope", "tools"], { encoding: "utf8", timeout: 30_000 });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Usage");
  });

  test("replay-swift compiles all targets by default, or the app's, the modules' or the seeder's", () => {
    expect(replayScope([])).toBe("all");
    for (const scope of ["all", "app", "modules", "seeder"]) expect(replayScope([scope])).toBe(scope);
    for (const args of [["tools"], ["App"], ["app", "seeder"], [""]]) expect(() => replayScope(args)).toThrow("scope");
    // Only the app target reads the generated app project: the CodeQL tools
    // job runs without a prebuild, and the modules need only the build log.
    const noProject = () => {
      throw new Error("The scope read the app project.");
    };
    const app = { log: "app-build.log", targets: ["WorkoutActivityExtension", "FitnessWatch", "bentFitness"] };
    const modules = { log: "app-build.log", targets: ["FitnessHealth", "FitnessCharts", "WorkoutActivity"] };
    const seeder = { log: "seeder-build.log", targets: ["HealthSeed", "SimulatorFlows"] };
    expect(replayBuilds("seeder", noProject)).toEqual([seeder]);
    expect(replayBuilds("modules", noProject)).toEqual([modules]);
    expect(replayBuilds("app", () => "bentFitness")).toEqual([app]);
    expect(replayBuilds("all", () => "bentFitness")).toEqual([
      { log: "app-build.log", targets: [...modules.targets, ...app.targets] },
      seeder,
    ]);
    expect(() => replayBuilds("app", noProject)).toThrow("app project");
    const source = readFileSync(new URL("../scripts/native.mjs", import.meta.url), "utf8");
    const replay = source.slice(source.indexOf('"replay-swift"(args)'), source.indexOf('"core-build"()'));
    // The command passes the project lookup itself, so it runs only when needed.
    expect(replay).toContain("const builds = replayBuilds(replayScope(args), project);");
  });
});

describe("the app's sign-in scopes", () => {
  test("the release check asks for exactly the scopes the app requests", async () => {
    const { appSettings } = await import("../src/config/variants.ts");
    expect(appSettings("production", {}).oauth.scopes.join(" ")).toBe(appScope);
  });
});
