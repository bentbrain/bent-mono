import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  automationBypassSecret,
  CURRENT_MAIN_STEP_NAME,
  checkPriorMutationIntent,
  formatPublicResult,
  HISTORY_LIMIT_TOKEN,
  isProductionRolledBack,
  normalizeHttpsOrigin,
  PROMOTE_STEP_NAME,
  QUALIFY_JOB_NAME,
  RELEASE_STEP_NAME,
  RETRY_SAFE_STEP_NAME,
  qualifyStagedDeployment,
  releaseVercelInCi,
  resolveProjectConfig,
  STAGE_STEP_NAME,
  verifyLiveProduction,
} from "./release-vercel-ci.mjs";
import { QualificationError } from "./require-release-checks.mjs";

// Step shapes of the Deploy <app> job in deploy-vercel.yml.
const jobSteps = (release, retrySafe) => [
  { name: CURRENT_MAIN_STEP_NAME, status: "completed", conclusion: "success" },
  { name: RELEASE_STEP_NAME, status: "completed", conclusion: release },
  ...(retrySafe
    ? [
        {
          name: RETRY_SAFE_STEP_NAME,
          status: "completed",
          conclusion: retrySafe,
        },
      ]
    : []),
];
// Released, or confirmed live production and skipped an unchanged app.
const RELEASED_STEPS = jobSteps("success");
// Failed after a stage or promote request may have reached Vercel.
const UNCERTAIN_STEPS = jobSteps("failure", "failure");
// Failed before any Vercel request, or after one with a known outcome.
const RETRY_SAFE_STEPS = jobSteps("failure", "success");
// Failed before the release step started.
const NOT_STARTED_STEPS = jobSteps("skipped");

// Fields of a canonical main run of deploy-vercel.yml.
const MAIN_RUN = {
  head_branch: "main",
  path: ".github/workflows/deploy-vercel.yml",
  repository: { full_name: "bentbrain/bent-mono" },
  head_repository: { full_name: "bentbrain/bent-mono" },
};

const sha = "a".repeat(40);
const prevSha = "9".repeat(40);
const fitnessApp = {
  name: "fitness",
  domains: ["fitness.bent.build"],
  directory: "apps/fitness",
  platform: "vercel",
  project: "fitness",
};
const wwwApp = {
  name: "www",
  domains: ["www.bent.build", "bent.build"],
  directory: "apps/www",
  platform: "vercel",
  project: "bent.build",
};
const stayApp = {
  name: "stay",
  domains: ["stay.bent.build"],
  directory: "apps/stay",
  platform: "vercel",
  project: "apartment-guide",
};
const projectConfig = {
  teamId: "team_fixture",
  projectId: "prj_fixture",
  requiredCheckId: "chk_quality",
  oauthClientId: "client_fixture_ios",
  oauthIssuer: "https://clerk.fitness.bent.build",
};

function mockReleaseHarness({
  app = fitnessApp,
  checkName = "Release qualification",
  liveProductionId = "dpl_previous",
  liveProductionSha = prevSha,
  aliasDeploymentId = liveProductionId,
  secondaryAliasDeploymentId = aliasDeploymentId,
  secondaryRedirectLocation = "https://www.bent.build/",
  hasBypass = true,
  commandForIgnoringBuildStep,
  lastAliasRequest,
  liveSourceSha,
  extraDomains = [],
  extraAliasDeploymentId = liveProductionId,
  // Vercel turns automatic domain assignment back on after the promotion;
  // `restoreIgnored` keeps it on through the restoring update.
  autoAssignAfterPromote = false,
  restoreIgnored = false,
  // `promoteReplyLost` promotes, then fails the request as a lost reply would.
  promoteReplyLost = false,
  // `promotePending` leaves the promotion's alias request pending.
  promotePending = false,
  stageStates = ["BUILDING", "READY"],
  // What the guide pictures check reports for the staged Fitness deployment.
  guidePictureFailures = [],
  affected = true,
  promoteFails = false,
  staleAliasAfterPromote = false,
  contractReply = { highest: 6, minimum: 6, deployment: "dpl_staged" },
} = {}) {
  const testBypassFixture = "test-bypass-fixture-value";
  const project = {
    id: projectConfig.projectId,
    accountId: projectConfig.teamId,
    name: app.project,
    rootDirectory: app.directory,
    nodeVersion: "24.x",
    sourceFilesOutsideRootDirectory: true,
    autoAssignCustomDomains: false,
    commandForIgnoringBuildStep,
    ...(lastAliasRequest ? { lastAliasRequest } : {}),
    ...(hasBypass
      ? {
          protectionBypass: {
            [testBypassFixture]: { scope: "automation-bypass", isEnvVar: true },
          },
        }
      : {}),
    link: {
      type: "github",
      org: "bentbrain",
      repo: "bent-mono",
      productionBranch: "main",
      repoId: 123,
    },
    targets: liveProductionId
      ? {
          production: {
            id: liveProductionId,
            meta: { githubCommitSha: liveProductionSha },
          },
        }
      : {},
  };
  const definition = {
    id: projectConfig.requiredCheckId,
    name: checkName,
    source: {
      kind: "git-provider",
      provider: "github",
      externalCheckName: "Release qualification",
    },
    blocks: "deployment-alias",
    targets: ["production"],
    projectId: projectConfig.projectId,
    ownerId: projectConfig.teamId,
  };
  const posts = [];
  const fetches = [];
  const rangeChecks = [];
  let stateIdx = 0;
  let stagedCreated = false;
  let canceledByIgnoreCommand = false;
  let promoted = false;
  let currentAliasId = aliasDeploymentId;
  let currentSecondaryAliasId = secondaryAliasDeploymentId;
  let clock = Date.now() - 120_000;

  const patches = [];
  const vercel = async (path, method = "GET", body) => {
    if (method === "PATCH") {
      patches.push({ path, body });
      if (!restoreIgnored && body?.autoAssignCustomDomains === false)
        project.autoAssignCustomDomains = false;
      return structuredClone(project);
    }
    if (method === "POST") {
      posts.push({ path, body });
      if (path === "/v13/deployments") {
        stagedCreated = true;
        canceledByIgnoreCommand =
          Boolean(commandForIgnoringBuildStep) &&
          body.projectSettings?.commandForIgnoringBuildStep !== "exit 1";
        return { id: "dpl_staged", secretBlob: "never-leak-raw-vercel-body" };
      }
      if (
        path === `/v10/projects/${projectConfig.projectId}/promote/dpl_staged`
      ) {
        if (promoteFails) throw new Error("uncertain network timeout");
        promoted = true;
        project.lastAliasRequest = {
          type: "promote",
          jobStatus: promotePending ? "pending" : "succeeded",
          toDeploymentId: "dpl_staged",
          requestedAt: clock,
        };
        if (autoAssignAfterPromote) project.autoAssignCustomDomains = true;
        project.targets = {
          production: {
            id: "dpl_staged",
            meta: { githubCommitSha: sha },
          },
        };
        if (!staleAliasAfterPromote) {
          currentAliasId = "dpl_staged";
          currentSecondaryAliasId = "dpl_staged";
        }
        if (promoteReplyLost) throw new Error("connection reset");
        return { promoted: true };
      }
    }
    if (path.startsWith(`/v9/projects/${projectConfig.projectId}/domains?`))
      return {
        domains: [...app.domains, ...extraDomains].map((name) => ({
          name,
          projectId: projectConfig.projectId,
          gitBranch: null,
          customEnvironmentId: null,
        })),
        pagination: { count: app.domains.length, next: null, prev: null },
      };
    if (path.startsWith("/v9/")) return structuredClone(project);
    if (path.startsWith("/v4/aliases/")) {
      const domain = decodeURIComponent(path.slice("/v4/aliases/".length));
      const isSecondary = domain === "bent.build";
      const deploymentId = extraDomains.includes(domain)
        ? promoted
          ? "dpl_staged"
          : extraAliasDeploymentId
        : isSecondary
          ? currentSecondaryAliasId
          : currentAliasId;
      // Vercel answers 404 for a domain with no alias.
      if (deploymentId === null)
        throw Object.assign(new Error("Vercel request failed with HTTP 404"), {
          status: 404,
        });
      return {
        alias: domain,
        deploymentId,
        projectId: projectConfig.projectId,
        redirect: isSecondary ? "www.bent.build" : null,
      };
    }
    if (path.startsWith("/v13/deployments/dpl_staged")) {
      const readyState = canceledByIgnoreCommand
        ? "CANCELED"
        : stageStates[Math.min(stateIdx++, stageStates.length - 1)];
      return {
        id: "dpl_staged",
        url: `${app.project.replace(".", "")}-staged.vercel.app`,
        project: { id: projectConfig.projectId },
        team: { id: projectConfig.teamId },
        name: app.project,
        target: "production",
        readyState,
        nodeVersion: "24.x",
        createdAt: 20,
        gitSource: { type: "github", sha, ref: "main", repoId: 123 },
        meta: {
          githubCommitOrg: "bentbrain",
          githubCommitRepo: "bent-mono",
          githubCommitSha: sha,
        },
      };
    }
    if (path.startsWith("/v13/deployments/")) {
      const id = path.slice("/v13/deployments/".length).split("?")[0];
      const commit =
        liveSourceSha ??
        (project.targets?.production?.id === id
          ? project.targets.production.meta.githubCommitSha
          : prevSha);
      return {
        id,
        project: { id: projectConfig.projectId },
        team: { id: projectConfig.teamId },
        name: app.project,
        target: "production",
        readyState: "READY",
        gitSource: { type: "github", sha: commit, ref: "main", repoId: 123 },
        meta: {
          githubCommitOrg: "bentbrain",
          githubCommitRepo: "bent-mono",
          githubCommitSha: commit,
        },
      };
    }
    if (path.includes("check-runs")) return { runs: [] };
    if (path.includes("/checks"))
      return { checks: [structuredClone(definition)] };
    if (path.includes("/v6/deployments")) {
      return {
        deployments: stagedCreated
          ? [
              { uid: "dpl_staged", created: 20, state: "READY" },
              ...(liveProductionId
                ? [{ uid: liveProductionId, created: 10, state: "READY" }]
                : []),
            ]
          : liveProductionId
            ? [{ uid: liveProductionId, created: 10, state: "READY" }]
            : [],
        pagination: { next: null },
      };
    }
    throw new Error(`Unexpected Vercel path: ${path}`);
  };

  const guidePictureChecks = [];
  const fetchImpl = async (url, init) => {
    const href = url.toString();
    fetches.push({ href, headers: init?.headers });
    if (href.includes(".vercel.app")) {
      if (!hasBypass) {
        return new Response("Protected by Vercel Authentication", {
          status: 302,
          headers: {
            "content-type": "text/plain",
            location: "https://vercel.com/sso-api?url=https://example",
          },
        });
      }
      assert.equal(
        init?.headers?.["x-vercel-protection-bypass"],
        testBypassFixture,
      );
    }
    if (href === "https://bent.build/") {
      return new Response("", {
        status: 308,
        headers: { location: secondaryRedirectLocation },
      });
    }
    if (href.endsWith("/api/contract")) {
      return new Response(JSON.stringify(contractReply), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (href.endsWith("/api/export")) {
      return new Response(
        "Sign in with your Fitness account to export your data.",
        {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        },
      );
    }
    if (href.endsWith("/api/app/illustration-reports")) {
      assert.equal(init?.method, "POST");
      assert.equal(init?.headers?.["X-Fitness-Contract"], "6");
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    if (href.endsWith("/.well-known/oauth-protected-resource")) {
      return new Response(
        JSON.stringify({
          resource: "https://fitness.bent.build/api/mcp",
          authorization_servers: [projectConfig.oauthIssuer],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (
      href.includes(
        `/api/health/devices/ready?clientId=${projectConfig.oauthClientId}`,
      )
    ) {
      return new Response(JSON.stringify({ enrollment: "enabled" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (
      href.includes(
        "/api/health/devices/ready?clientId=release-check-unlisted-client",
      )
    ) {
      return new Response(JSON.stringify({ code: "client_not_allowed" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("<!doctype html><html><body>OK</body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  };

  return {
    posts,
    patches,
    fetches,
    vercel,
    github: async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return { workflow_runs: [] };
      }
      throw new Error(`Unexpected GitHub path: ${path}`);
    },
    fetchImpl,
    guidePictureChecks,
    checkGuidePictures: async (input) => {
      guidePictureChecks.push(input);
      return guidePictureFailures;
    },
    qualify: async () => ({
      sha,
      qualityRunId: 42,
      qualityAttempt: 1,
      pullRequest: 167,
    }),
    checkout: async () => {},
    rangeChecks,
    checkRange: async (input) => {
      rangeChecks.push({
        app: input.app.name,
        previous: input.previous,
        sha: input.sha,
      });
      return [];
    },
    checkAffected: (_appName, baseSha) => ({
      app: app.name,
      base: baseSha,
      head: sha,
      affected: baseSha === sha ? false : affected,
      reason:
        baseSha === sha
          ? "already deployed at head"
          : affected
            ? "application inputs changed"
            : "application inputs unchanged",
      matchedFiles: affected ? [`${app.directory}/src/app.tsx`] : [],
    }),
    sleep: async () => {
      clock += 20_000;
    },
    now: () => clock,
    wasPromoted: () => promoted,
  };
}

test("resolveProjectConfig reads VERCEL_PROJECTS_JSON and rejects invalid IDs", () => {
  const cfg = resolveProjectConfig("fitness", {
    VERCEL_ORG_ID: "team_abc",
    VERCEL_PROJECTS_JSON: JSON.stringify({
      fitness: {
        projectId: "prj_123",
        requiredCheckId: "chk_456",
        oauthClientId: "client_ios_1",
        oauthIssuer: "https://clerk.fitness.bent.build",
      },
    }),
  });
  assert.deepEqual(cfg, {
    teamId: "team_abc",
    projectId: "prj_123",
    requiredCheckId: "chk_456",
    oauthClientId: "client_ios_1",
    oauthIssuer: "https://clerk.fitness.bent.build",
  });
  assert.throws(
    () =>
      resolveProjectConfig("fitness", {
        VERCEL_ORG_ID: "team_abc",
        VERCEL_PROJECTS_JSON: JSON.stringify({
          fitness: { projectId: "prj_123", requiredCheckId: "chk_456" },
        }),
      }),
    /oauthClientId and oauthIssuer/,
  );
  assert.throws(
    () =>
      resolveProjectConfig("fitness", {
        VERCEL_ORG_ID: "bad",
        VERCEL_PROJECTS_JSON: "{}",
      }),
    /VERCEL_ORG_ID/,
  );
  assert.throws(
    () =>
      resolveProjectConfig("www", {
        VERCEL_ORG_ID: "team_abc",
        VERCEL_PROJECTS_JSON: JSON.stringify({
          fitness: { projectId: "prj_123", requiredCheckId: "chk_456" },
        }),
      }),
    /Missing or invalid Vercel project configuration/,
  );
});

test("skips unaffected apps without staging or promoting, and verifies live readback on same-SHA rerun", async () => {
  const unaffected = mockReleaseHarness({ app: wwwApp, affected: false });
  const skipped = await releaseVercelInCi(
    { app: wwwApp, sha, projectConfig },
    unaffected,
  );
  assert.equal(skipped.status, "skipped");
  assert.equal(unaffected.posts.length, 0);
  assert.equal(unaffected.fetches.length, 0);

  // Rerun when live production already serves `sha` must still verify live aliases + HTTP endpoints.
  const rerun = mockReleaseHarness({
    app: wwwApp,
    liveProductionSha: sha,
    affected: false,
  });
  const rerunResult = await releaseVercelInCi(
    { app: wwwApp, sha, projectConfig },
    rerun,
  );
  assert.equal(rerunResult.status, "skipped");
  assert.equal(rerunResult.live?.deploymentId, "dpl_previous");
  assert.equal(
    rerun.fetches.some((f) => f.href === "https://www.bent.build/"),
    true,
  );
  assert.equal(
    rerun.fetches.some((f) => f.href === "https://bent.build/"),
    true,
  );
});

test("builds a selected app even when the Vercel Git ignore command would cancel its candidate", async () => {
  const options = { app: wwwApp, sha, projectConfig };
  const commandForIgnoringBuildStep = "exit 0";
  const unchanged = mockReleaseHarness({
    app: wwwApp,
    affected: false,
    commandForIgnoringBuildStep,
  });
  assert.equal((await releaseVercelInCi(options, unchanged)).status, "skipped");
  assert.deepEqual(unchanged.posts, []);

  const selected = mockReleaseHarness({
    app: wwwApp,
    commandForIgnoringBuildStep,
  });
  assert.equal((await releaseVercelInCi(options, selected)).status, "promoted");
  assert.deepEqual(selected.posts[0].body.projectSettings, {
    commandForIgnoringBuildStep: "exit 1",
  });
});

test("stages, qualifies smoke + /api/contract, promotes, and verifies live fitness deployment", async () => {
  const h = mockReleaseHarness({ app: fitnessApp, affected: true });
  const result = await releaseVercelInCi(
    { app: fitnessApp, sha, projectConfig, recordsContract: 6 },
    h,
  );
  assert.equal(result.status, "promoted");
  assert.equal(result.deploymentId, "dpl_staged");
  assert.equal(h.wasPromoted(), true);
  assert.deepEqual(
    h.posts.map((p) => p.path),
    [
      "/v13/deployments",
      `/v10/projects/${projectConfig.projectId}/promote/dpl_staged`,
    ],
  );
  assert.equal(
    h.fetches.some((f) => f.href === "https://fitness.bent.build/api/contract"),
    true,
  );
  assert.equal(
    h.fetches.some((f) => f.href.endsWith(".vercel.app/api/export")),
    true,
  );
  assert.equal(h.guidePictureChecks.length, 1);
  assert.match(h.guidePictureChecks[0].origin, /^https:\/\/.+\.vercel\.app$/);
  assert.ok(h.guidePictureChecks[0].headers["x-vercel-protection-bypass"]);
  assert.equal(
    h.fetches.some((f) =>
      f.href.endsWith(".vercel.app/api/app/illustration-reports"),
    ),
    true,
  );
  assert.equal(
    h.fetches.some((f) =>
      f.href.endsWith(".vercel.app/.well-known/oauth-protected-resource"),
    ),
    true,
  );
  assert.equal(
    h.fetches.some((f) =>
      f.href.includes(
        `.vercel.app/api/health/devices/ready?clientId=${projectConfig.oauthClientId}`,
      ),
    ),
    true,
  );
  assert.equal(
    h.fetches.some((f) =>
      f.href.includes(
        ".vercel.app/api/health/devices/ready?clientId=release-check-unlisted-client",
      ),
    ),
    true,
  );
});

test("refuses to promote Fitness while the guide pictures aren't served", async () => {
  const h = mockReleaseHarness({
    app: fitnessApp,
    affected: true,
    guidePictureFailures: [
      "https://assets.bent.build/fitness/exercise-guides/manifest.json: HTTP 404",
    ],
  });
  await assert.rejects(
    releaseVercelInCi(
      { app: fitnessApp, sha, projectConfig, recordsContract: 6 },
      h,
    ),
    /doesn't serve 1 guide picture checks, starting with: https:\/\/assets\.bent\.build\/fitness\/exercise-guides\/manifest\.json: HTTP 404/,
  );
  assert.equal(h.wasPromoted(), false);
});

test("rejects Fitness metadata with multiple issuers or readiness endpoints that accept unlisted client IDs", async () => {
  const baseHarness = mockReleaseHarness({ app: fitnessApp });
  await assert.rejects(
    qualifyStagedDeployment({
      app: fitnessApp,
      deployment: { id: "dpl_staged", url: "fitness-staged.vercel.app" },
      project: {
        protectionBypass: {
          "test-bypass-fixture-value": {
            scope: "automation-bypass",
            isEnvVar: true,
          },
        },
      },
      projectConfig,
      recordsContract: 6,
      fetchImpl: async (url, init) => {
        if (url.toString().endsWith("/.well-known/oauth-protected-resource")) {
          return new Response(
            JSON.stringify({
              resource: "https://fitness.bent.build/api/mcp",
              authorization_servers: [
                projectConfig.oauthIssuer,
                "https://extra.example.com",
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return baseHarness.fetchImpl(url, init);
      },
      checkGuidePictures: async () => [],
      retryDelayMs: 0,
      sleep: async () => {},
    }),
    /does not match the production issuer/,
  );

  await assert.rejects(
    qualifyStagedDeployment({
      app: fitnessApp,
      deployment: { id: "dpl_staged", url: "fitness-staged.vercel.app" },
      project: {
        protectionBypass: {
          "test-bypass-fixture-value": {
            scope: "automation-bypass",
            isEnvVar: true,
          },
        },
      },
      projectConfig,
      recordsContract: 6,
      fetchImpl: async (url, init) => {
        if (url.toString().includes("clientId=release-check-unlisted-client")) {
          return new Response(JSON.stringify({ enrollment: "enabled" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return baseHarness.fetchImpl(url, init);
      },
      checkGuidePictures: async () => [],
      retryDelayMs: 0,
      sleep: async () => {},
    }),
    /did not reject an unlisted OAuth client ID/,
  );
});

test("waits for pending Vercel alias assignment (rollbackInfo=true, jobStatus=succeeded) before deciding skip or deploy", async () => {
  const h = mockReleaseHarness({
    app: wwwApp,
    checkName: "Monorepo Quality deployment-alias",
    liveProductionId: "dpl_old",
    liveProductionSha: sha,
    // Production settles on dpl_old, built from prevSha.
    liveSourceSha: prevSha,
    aliasDeploymentId: "dpl_old",
    affected: true,
  });
  let projectReads = 0;
  const projectPaths = [];
  const settlingVercel = async (path, method, body) => {
    if (
      path.startsWith("/v9/") &&
      !path.includes("/domains?") &&
      method === undefined
    ) {
      projectPaths.push(path);
      projectReads++;
      if (projectReads === 1) {
        const res = await h.vercel(path, method, body);
        return {
          ...res,
          lastAliasRequest: { jobStatus: "pending", type: "promote" },
        };
      }
      const res = await h.vercel(path, method, body);
      // After alias settles, live target has moved to a different commit (`prevSha`)
      // so the revert commit `sha` must NOT skip!
      if (!h.wasPromoted()) {
        res.targets.production = {
          id: "dpl_old",
          meta: { githubCommitSha: prevSha },
        };
      }
      return {
        ...res,
        lastAliasRequest: h.wasPromoted()
          ? res.lastAliasRequest
          : { jobStatus: "succeeded", type: "promote" },
      };
    }
    return h.vercel(path, method, body);
  };
  const result = await releaseVercelInCi(
    { app: wwwApp, sha, projectConfig },
    { ...h, vercel: settlingVercel },
  );
  assert.equal(result.status, "promoted");
  assert.equal(projectReads >= 2, true);
  assert.equal(
    projectPaths.every((p) => p.includes("rollbackInfo=true")),
    true,
  );
});

test("rejects primary Fitness domain redirect in verifyLiveProduction", async () => {
  const h = mockReleaseHarness({
    app: fitnessApp,
    liveProductionId: "dpl_staged",
    aliasDeploymentId: "dpl_staged",
  });
  const redirectingVercel = async (path, method, body) => {
    const res = await h.vercel(path, method, body);
    if (path.startsWith("/v4/aliases/fitness.bent.build")) {
      return { ...res, redirect: "other.bent.build" };
    }
    return res;
  };
  await assert.rejects(
    verifyLiveProduction({
      app: fitnessApp,
      projectId: projectConfig.projectId,
      deploymentId: "dpl_staged",
      recordsContract: 6,
      vercel: redirectingVercel,
      fetchImpl: async () =>
        new Response("", {
          status: 308,
          headers: { location: "https://other.bent.build/" },
        }),
      pollIntervalMs: 1_000,
      timeoutMs: 25_000,
      sleep: h.sleep,
      now: h.now,
    }),
    /Primary Fitness domain must serve directly/,
  );
});

test("rejects nonnumeric live Fitness contract values and allowlists public stdout result fields", async () => {
  const h = mockReleaseHarness({
    app: fitnessApp,
    liveProductionId: "dpl_staged",
    aliasDeploymentId: "dpl_staged",
    contractReply: {
      highest: "LEAK_NONNUMERIC",
      minimum: 6,
      deployment: "dpl_staged",
    },
  });
  await assert.rejects(
    verifyLiveProduction({
      app: fitnessApp,
      projectId: projectConfig.projectId,
      deploymentId: "dpl_staged",
      recordsContract: 6,
      vercel: h.vercel,
      fetchImpl: h.fetchImpl,
      pollIntervalMs: 1_000,
      timeoutMs: 25_000,
      sleep: h.sleep,
      now: h.now,
    }),
    (error) => {
      assert.equal(error.code, "LIVE_VERIFICATION_FAILED");
      assert.equal(error.message.includes("LEAK_NONNUMERIC"), false);
      return true;
    },
  );

  const publicOut = formatPublicResult({
    app: "fitness",
    sha,
    status: "promoted",
    previousProductionId: "dpl_prev",
    previousProductionSha: "not-a-valid-sha-LEAK",
    deploymentId: "dpl_staged",
    extraSecretField: "NEVER_LOG",
    live: {
      deploymentId: "dpl_staged",
      domains: [{ domain: "fitness.bent.build", redirect: null }],
      contract: { highest: "LEAK", minimum: 6 },
    },
  });
  assert.equal(JSON.stringify(publicOut).includes("LEAK"), false);
  assert.equal(JSON.stringify(publicOut).includes("NEVER_LOG"), false);
  assert.equal(publicOut.previousProductionSha, null);
  assert.equal(publicOut.live.contract, undefined);
});

test("verifies all configured production aliases including redirects and fails if an alias stays on old deployment", async () => {
  const ok = mockReleaseHarness({
    app: wwwApp,
    checkName: "Monorepo Quality deployment-alias",
    affected: true,
  });
  const result = await releaseVercelInCi(
    { app: wwwApp, sha, projectConfig },
    ok,
  );
  assert.equal(result.status, "promoted");
  assert.deepEqual(result.live.domains, [
    { domain: "www.bent.build", redirect: null },
    { domain: "bent.build", redirect: "www.bent.build" },
  ]);

  const staleAlias = mockReleaseHarness({
    app: wwwApp,
    checkName: "Monorepo Quality deployment-alias",
    affected: true,
    staleAliasAfterPromote: true,
  });
  await assert.rejects(
    releaseVercelInCi(
      { app: wwwApp, sha, projectConfig },
      { ...staleAlias, liveTimeoutMs: 40_000 },
    ),
    /aliases did not converge/,
  );
});

test("does not skip when a secondary domain alias is still on an older deployment, and rejects unexpected redirect ports", async () => {
  const divergent = mockReleaseHarness({
    app: wwwApp,
    checkName: "Monorepo Quality deployment-alias",
    liveProductionId: "dpl_previous",
    liveProductionSha: sha,
    aliasDeploymentId: "dpl_previous",
    secondaryAliasDeploymentId: "dpl_olderAlias",
    affected: false,
  });
  const reconciled = await releaseVercelInCi(
    { app: wwwApp, sha, projectConfig },
    divergent,
  );
  assert.equal(reconciled.status, "promoted");
  assert.equal(divergent.wasPromoted(), true);

  const badPort = mockReleaseHarness({
    app: wwwApp,
    checkName: "Monorepo Quality deployment-alias",
    secondaryRedirectLocation: "https://www.bent.build:444/",
    affected: true,
  });
  await assert.rejects(
    releaseVercelInCi(
      { app: wwwApp, sha, projectConfig },
      { ...badPort, liveTimeoutMs: 40_000 },
    ),
    /Live verification at https:\/\/bent\.build\/ did not confirm/,
  );
});

test("writes only fixed error codes to summaryFile and never leaks provider headers, errorCode, or raw JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "release-ci-summary-"));
  try {
    // Case 1: promote failure with arbitrary error text
    const promoteSummary = join(dir, "promote.json");
    const h = mockReleaseHarness({
      app: wwwApp,
      checkName: "Monorepo Quality deployment-alias",
      affected: true,
      promoteFails: true,
    });
    await assert.rejects(
      releaseVercelInCi(
        { app: wwwApp, sha, projectConfig, summaryFile: promoteSummary },
        h,
      ),
      (error) => {
        assert.equal(error.code, "PROMOTE_FAILED");
        assert.equal(
          error.message.includes("uncertain network timeout"),
          false,
        );
        return true;
      },
    );
    const text = await readFile(promoteSummary, "utf8");
    assert.equal(text.includes("never-leak-raw-vercel-body"), false);
    assert.equal(text.includes("uncertain network timeout"), false);
    const summary = JSON.parse(text);
    assert.deepEqual(Object.keys(summary).sort(), [
      "app",
      "at",
      "errorCode",
      "mutationUncertain",
      "phase",
      "previousProductionId",
      "sha",
      "stagedDeploymentId",
      "status",
    ]);
    assert.equal(summary.phase, "promote-intent");
    assert.equal(summary.mutationUncertain, true);
    assert.equal(summary.stagedDeploymentId, "dpl_staged");
    assert.equal(summary.status, "failed");
    assert.equal(summary.errorCode, "PROMOTE_FAILED");

    // Case 2: staged Content-Type header, Vercel errorCode, and malformed JSON text never leak
    const headerSummary = join(dir, "header.json");
    const headerHarness = mockReleaseHarness({
      app: wwwApp,
      checkName: "Monorepo Quality deployment-alias",
      affected: true,
    });
    const leakFetch = async () =>
      new Response("nope", {
        status: 500,
        headers: { "content-type": "text/plain; secret=HEADER_LEAK_TOKEN" },
      });
    await assert.rejects(
      releaseVercelInCi(
        { app: wwwApp, sha, projectConfig, summaryFile: headerSummary },
        { ...headerHarness, fetchImpl: leakFetch, retryDelayMs: 0 },
      ),
      (error) => {
        assert.equal(error.code, "SMOKE_CHECK_FAILED");
        assert.equal(error.message.includes("HEADER_LEAK_TOKEN"), false);
        return true;
      },
    );
    const headerText = await readFile(headerSummary, "utf8");
    assert.equal(headerText.includes("HEADER_LEAK_TOKEN"), false);
    assert.equal(JSON.parse(headerText).errorCode, "SMOKE_CHECK_FAILED");
    assert.equal(JSON.parse(headerText).mutationUncertain, false);

    const buildFailSummary = join(dir, "build-fail.json");
    const buildFailHarness = mockReleaseHarness({
      app: wwwApp,
      checkName: "Monorepo Quality deployment-alias",
      stageStates: ["ERROR"],
      affected: true,
    });
    const leakErrorCodeVercel = async (path, method, body) => {
      const res = await buildFailHarness.vercel(path, method, body);
      if (path.startsWith("/v13/deployments/dpl_staged")) {
        return { ...res, errorCode: "PRIVATE_PROVIDER_LEAK_CODE" };
      }
      return res;
    };
    await assert.rejects(
      releaseVercelInCi(
        { app: wwwApp, sha, projectConfig, summaryFile: buildFailSummary },
        { ...buildFailHarness, vercel: leakErrorCodeVercel },
      ),
      (error) => {
        assert.equal(error.code, "STAGED_BUILD_FAILED");
        assert.equal(
          error.message.includes("PRIVATE_PROVIDER_LEAK_CODE"),
          false,
        );
        return true;
      },
    );
    const buildFailText = await readFile(buildFailSummary, "utf8");
    assert.equal(buildFailText.includes("PRIVATE_PROVIDER_LEAK_CODE"), false);
    assert.equal(JSON.parse(buildFailText).errorCode, "STAGED_BUILD_FAILED");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects protected deployments missing automation bypass and rejects unauthenticated stay promotion", async () => {
  const h = mockReleaseHarness({ app: wwwApp, hasBypass: false });
  await assert.rejects(
    releaseVercelInCi({ app: wwwApp, sha, projectConfig }, h),
    /protected by Vercel Authentication/,
  );
  assert.equal(h.wasPromoted(), false);

  await assert.rejects(
    releaseVercelInCi({ app: stayApp, sha, projectConfig }, h),
    /Stay requires authenticated host and guest runtime qualification/,
  );
  await assert.rejects(
    qualifyStagedDeployment({
      app: stayApp,
      deployment: { id: "dpl_1", url: "stay-1.vercel.app" },
      project: {},
    }),
    /Stay requires authenticated host and guest runtime qualification/,
  );
  assert.equal(automationBypassSecret({ protectionBypass: {} }), null);
});

test("normalizes trailing slash in Fitness OAuth issuer to match iPhone EAS config", async () => {
  assert.equal(
    normalizeHttpsOrigin("https://clerk.example.com/"),
    "https://clerk.example.com",
  );
  assert.equal(normalizeHttpsOrigin("https://clerk.example.com//"), null);
  assert.equal(normalizeHttpsOrigin("https://clerk.example.com/oauth"), null);

  const fromJson = resolveProjectConfig("fitness", {
    VERCEL_ORG_ID: "team_abc",
    VERCEL_PROJECTS_JSON: JSON.stringify({
      fitness: {
        projectId: "prj_123",
        requiredCheckId: "chk_456",
        oauthClientId: "client_ios_1",
        oauthIssuer: "https://clerk.example.com/",
      },
    }),
  });
  assert.equal(fromJson.oauthIssuer, "https://clerk.example.com");

  const fromEnv = resolveProjectConfig("fitness", {
    VERCEL_ORG_ID: "team_abc",
    VERCEL_PROJECT_ID: "prj_123",
    VERCEL_REQUIRED_CHECK_ID: "chk_456",
    FITNESS_OAUTH_CLIENT_ID: "client_ios_1",
    FITNESS_OAUTH_ISSUER: "https://clerk.example.com/",
  });
  assert.equal(fromEnv.oauthIssuer, "https://clerk.example.com");

  const h = mockReleaseHarness({ app: fitnessApp, affected: true });
  const result = await releaseVercelInCi(
    {
      app: fitnessApp,
      sha,
      projectConfig: {
        ...projectConfig,
        oauthIssuer: "https://clerk.fitness.bent.build/",
      },
      recordsContract: 6,
    },
    h,
  );
  assert.equal(result.status, "promoted");
});

test("blocks subsequent CI runs after an unresolved stage or promote timeout until reconciled", async () => {
  const dir = await mkdtemp(join(tmpdir(), "release-vercel-unresolved-"));
  try {
    // Case 1: Timed-out POST /v13/deployments leaves inventory unchanged; a second
    // invocation sharing the summary file OR seeing the failed CI run refuses to POST again.
    const summaryFile = join(dir, "fitness-summary.json");
    const h1 = mockReleaseHarness({ app: fitnessApp, affected: true });
    let createCalls = 0;
    const timeoutCreateVercel = async (path, method = "GET", body) => {
      if (method === "POST" && path === "/v13/deployments") {
        createCalls++;
        throw new Error("socket timed out");
      }
      return h1.vercel(path, method, body);
    };
    await assert.rejects(
      releaseVercelInCi(
        {
          app: fitnessApp,
          sha,
          projectConfig,
          recordsContract: 6,
          summaryFile,
        },
        { ...h1, vercel: timeoutCreateVercel },
      ),
      (error) => {
        assert.equal(error.code, "STAGE_FAILED");
        return true;
      },
    );
    assert.equal(createCalls, 1);
    assert.equal(
      JSON.parse(await readFile(summaryFile, "utf8")).mutationUncertain,
      true,
    );

    // Next invocation with the same summary file refuses BEFORE any second POST.
    await assert.rejects(
      releaseVercelInCi(
        {
          app: fitnessApp,
          sha,
          projectConfig,
          recordsContract: 6,
          summaryFile,
        },
        { ...h1, vercel: timeoutCreateVercel },
      ),
      (error) => {
        assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
        return true;
      },
    );
    assert.equal(createCalls, 1);

    // Case 2: Fresh CI runner (new summary file) checks GitHub Actions history:
    // Run 100-1 failed in Stage candidate deployment, Run 101-1 failed before Stage
    // (blocked), Run 103-1 is a newer queued run behind Run 102-1.
    const githubHistory = async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return {
          workflow_runs: [
            { ...MAIN_RUN, id: 103, run_attempt: 1, status: "queued" },
            { ...MAIN_RUN, id: 102, run_attempt: 1, status: "in_progress" },
            { ...MAIN_RUN, id: 101, run_attempt: 1, status: "completed" },
            { ...MAIN_RUN, id: 100, run_attempt: 1, status: "completed" },
            { ...MAIN_RUN, id: 99, run_attempt: 1, status: "completed" },
          ],
        };
      }
      if (path.includes("/runs/103/attempts/1/jobs")) {
        return {
          total_count: 1,
          jobs: [
            { name: "Deploy fitness", status: "queued", conclusion: null },
          ],
        };
      }
      if (path.includes("/runs/101/attempts/1/jobs")) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "failure",
              steps: NOT_STARTED_STEPS,
            },
          ],
        };
      }
      if (path.includes("/runs/100/attempts/1/jobs")) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "failure",
              steps: UNCERTAIN_STEPS,
            },
          ],
        };
      }
      if (path.includes("/runs/99/attempts/1/jobs")) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "success",
              steps: RELEASED_STEPS,
            },
          ],
        };
      }
      throw new Error(`Unexpected GitHub path: ${path}`);
    };

    const h2 = mockReleaseHarness({ app: fitnessApp, affected: true });
    await assert.rejects(
      releaseVercelInCi(
        {
          app: fitnessApp,
          sha,
          projectConfig,
          recordsContract: 6,
          currentRunId: 102,
          currentRunAttempt: 1,
          eventName: "workflow_run",
        },
        { ...h2, github: githubHistory },
      ),
      (error) => {
        assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
        assert.match(error.message, /100-1/);
        return true;
      },
    );
    assert.equal(h2.posts.length, 0);

    // Reconciling via workflow_run is rejected; wrong attempt ID is rejected.
    await assert.rejects(
      checkPriorMutationIntent({
        appName: "fitness",
        currentRunId: 102,
        currentRunAttempt: 1,
        eventName: "workflow_run",
        reconciledRun: "100-1",
        github: githubHistory,
      }),
      (error) => {
        assert.equal(error.code, "INVALID_INPUT");
        return true;
      },
    );
    await assert.rejects(
      checkPriorMutationIntent({
        appName: "fitness",
        currentRunId: 102,
        currentRunAttempt: 1,
        eventName: "workflow_dispatch",
        reconciledRun: "999-1",
        github: githubHistory,
      }),
      (error) => {
        assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
        return true;
      },
    );

    // Same-run rerun (attempt 2 of run 100) also blocks without reconciliation.
    const rerunHistory = async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return {
          workflow_runs: [
            { ...MAIN_RUN, id: 100, run_attempt: 2, status: "in_progress" },
            { ...MAIN_RUN, id: 99, run_attempt: 1, status: "completed" },
          ],
        };
      }
      return githubHistory(path);
    };
    await assert.rejects(
      checkPriorMutationIntent({
        appName: "fitness",
        currentRunId: 100,
        currentRunAttempt: 2,
        eventName: "workflow_run",
        github: rerunHistory,
      }),
      (error) => {
        assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
        assert.match(error.message, /100-1/);
        return true;
      },
    );

    // Manual workflow_dispatch reconciliation matching exact unresolved attempt proceeds.
    const reconciledResult = await releaseVercelInCi(
      {
        app: fitnessApp,
        sha,
        projectConfig,
        recordsContract: 6,
        currentRunId: 102,
        currentRunAttempt: 1,
        eventName: "workflow_dispatch",
        reconciledRun: "100-1",
      },
      { ...h2, github: githubHistory },
    );
    assert.equal(reconciledResult.status, "promoted");
    assert.equal(h2.posts.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("allows automatic retry after an earlier failed qualification", async () => {
  const dir = await mkdtemp(join(tmpdir(), "release-vercel-retry-"));
  try {
    const nonMutatingHistory = async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return {
          workflow_runs: [
            { ...MAIN_RUN, id: 202, run_attempt: 1, status: "in_progress" },
            { ...MAIN_RUN, id: 201, run_attempt: 1, status: "in_progress" },
            { ...MAIN_RUN, id: 200, run_attempt: 1, status: "completed" },
          ],
        };
      }
      // Run 201 dispatched only www (qualify completed, no Deploy fitness job).
      if (path.includes("/runs/201/attempts/1/jobs")) {
        return {
          total_count: 2,
          jobs: [
            {
              name: QUALIFY_JOB_NAME,
              status: "completed",
              conclusion: "success",
            },
            { name: "Deploy www", status: "in_progress", conclusion: null },
          ],
        };
      }
      // Run 200 staged cleanly, failed smoke check, skipped promote -> non-mutating.
      if (path.includes("/runs/200/attempts/1/jobs")) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "failure",
              steps: [
                {
                  name: STAGE_STEP_NAME,
                  status: "completed",
                  conclusion: "success",
                },
                {
                  name: PROMOTE_STEP_NAME,
                  status: "completed",
                  conclusion: "skipped",
                },
              ],
            },
          ],
        };
      }
      throw new Error(`Unexpected GitHub path: ${path}`);
    };

    const retryMarker = join(dir, "retry-safe");
    const summaryFile = join(dir, "summary", "fitness.json");
    const h = mockReleaseHarness({ app: fitnessApp, affected: true });
    const common = {
      app: fitnessApp,
      sha,
      projectConfig,
      recordsContract: 6,
      retryMarker,
      tempBase: dir,
      summaryFile,
      currentRunId: 202,
      currentRunAttempt: 1,
      eventName: "workflow_run",
    };
    const deps = { ...h, github: nonMutatingHistory };

    const promoted = await releaseVercelInCi(common, deps);
    assert.equal(promoted.status, "promoted");
    assert.equal(promoted.deploymentId, "dpl_staged");
    assert.equal(h.posts.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("catches a failed rerun of an older run that executed after a newer successful run", async () => {
  // Run 100-1 failed at T1 (before 102-1 succeeded at T3 -> cleared).
  // Run 102-1 succeeded at T3.
  // Run 101-2 (rerun of older run ID 101) failed during promotion at T5 > T3 -> MUST block!
  const t1 = "2026-06-01T01:00:00Z";
  const t3 = "2026-06-01T03:00:00Z";
  const t5 = "2026-06-01T05:00:00Z";
  const interleavedHistory = (omitUpdatedAt) => async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs")) {
      return {
        workflow_runs: [
          {
            ...MAIN_RUN,
            id: 103,
            run_attempt: 1,
            status: "in_progress",
            created_at: "2026-06-01T06:00:00Z",
            ...(omitUpdatedAt ? {} : { updated_at: "2026-06-01T06:00:00Z" }),
          },
          {
            ...MAIN_RUN,
            id: 102,
            run_attempt: 1,
            status: "completed",
            created_at: "2026-06-01T02:50:00Z",
            ...(omitUpdatedAt ? {} : { updated_at: t3 }),
          },
          {
            ...MAIN_RUN,
            id: 101,
            run_attempt: 2,
            status: "completed",
            created_at: "2026-06-01T01:50:00Z",
            ...(omitUpdatedAt ? {} : { updated_at: t5 }),
          },
          {
            ...MAIN_RUN,
            id: 100,
            run_attempt: 1,
            status: "completed",
            created_at: "2026-06-01T00:50:00Z",
            ...(omitUpdatedAt ? {} : { updated_at: t1 }),
          },
        ],
      };
    }
    if (path.includes("/runs/102/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "success",
            started_at: "2026-06-01T02:55:00Z",
            completed_at: t3,
            steps: RELEASED_STEPS,
          },
        ],
      };
    }
    if (path.includes("/runs/101/attempts/2/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "failure",
            started_at: "2026-06-01T04:55:00Z",
            completed_at: t5,
            steps: UNCERTAIN_STEPS,
          },
        ],
      };
    }
    if (path.includes("/runs/101/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "failure",
            started_at: "2026-06-01T01:55:00Z",
            completed_at: "2026-06-01T02:00:00Z",
            steps: NOT_STARTED_STEPS,
          },
        ],
      };
    }
    if (path.includes("/runs/100/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "failure",
            started_at: "2026-06-01T00:55:00Z",
            completed_at: t1,
            steps: UNCERTAIN_STEPS,
          },
        ],
      };
    }
    throw new Error(`Unexpected GitHub path: ${path}`);
  };

  for (const omitUpdatedAt of [false, true]) {
    await assert.rejects(
      checkPriorMutationIntent({
        appName: "fitness",
        currentRunId: 103,
        currentRunAttempt: 1,
        eventName: "workflow_run",
        github: interleavedHistory(omitUpdatedAt),
      }),
      (error) => {
        assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
        assert.match(error.message, /101-2/);
        assert.equal(error.message.includes("100-1"), false);
        return true;
      },
    );
  }
});

test("skips single-attempt skipped runs, allows history-limit reconciliation, and ignores queued/pending jobs regardless of run ID", async () => {
  // 25 skipped runs when deployment was disabled do not exhaust lookup budget.
  const skippedRuns = Array.from({ length: 25 }, (_, i) => ({
    ...MAIN_RUN,
    id: 500 - i,
    run_attempt: 1,
    status: "completed",
    conclusion: "skipped",
    updated_at: `2026-06-01T00:${String(25 - i).padStart(2, "0")}:00Z`,
  }));
  await checkPriorMutationIntent({
    appName: "fitness",
    currentRunId: 501,
    currentRunAttempt: 1,
    github: async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return { workflow_runs: skippedRuns };
      }
      throw new Error(`Should not inspect skipped runs: ${path}`);
    },
  });

  // 21 unrelated runs exhaust maxJobLookups=20; automatic run fails with history-limit,
  // manual workflow_dispatch with reconciled_run=history-limit establishes baseline.
  const unrelatedRuns = Array.from({ length: 21 }, (_, i) => ({
    ...MAIN_RUN,
    id: 600 - i,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    updated_at: `2026-06-01T01:${String(21 - i).padStart(2, "0")}:00Z`,
  }));
  const unrelatedGithub = async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs")) {
      return { workflow_runs: unrelatedRuns };
    }
    return {
      total_count: 1,
      jobs: [
        { name: "Deploy www", status: "completed", conclusion: "success" },
      ],
    };
  };
  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 601,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      github: unrelatedGithub,
      maxJobLookups: 20,
    }),
    (error) => {
      assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
      assert.match(error.message, new RegExp(HISTORY_LIMIT_TOKEN));
      return true;
    },
  );
  const reconciled = await checkPriorMutationIntent({
    appName: "fitness",
    currentRunId: 601,
    currentRunAttempt: 1,
    eventName: "workflow_dispatch",
    reconciledRun: HISTORY_LIMIT_TOKEN,
    github: unrelatedGithub,
    maxJobLookups: 20,
  });
  assert.equal(reconciled.reconciled, true);

  // Newer pending job (703) AND older queued job (700) do not block run 701;
  // an in_progress job (704) DOES block.
  const queuedGithub = (includeInProgress) => async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs")) {
      return {
        workflow_runs: [
          ...(includeInProgress
            ? [{ ...MAIN_RUN, id: 704, run_attempt: 1, status: "in_progress" }]
            : []),
          { ...MAIN_RUN, id: 703, run_attempt: 1, status: "queued" },
          { ...MAIN_RUN, id: 701, run_attempt: 1, status: "in_progress" },
          { ...MAIN_RUN, id: 700, run_attempt: 1, status: "queued" },
        ],
      };
    }
    if (path.includes("/runs/704/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          { name: "Deploy fitness", status: "in_progress", conclusion: null },
        ],
      };
    }
    if (path.includes("/runs/703/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [{ name: "Deploy fitness", status: "pending", conclusion: null }],
      };
    }
    if (path.includes("/runs/700/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [{ name: "Deploy fitness", status: "queued", conclusion: null }],
      };
    }
    throw new Error(`Unexpected GitHub path: ${path}`);
  };

  await checkPriorMutationIntent({
    appName: "fitness",
    currentRunId: 701,
    currentRunAttempt: 1,
    github: queuedGithub(false),
  });
  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 701,
      currentRunAttempt: 1,
      github: queuedGithub(true),
    }),
    (error) => {
      assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
      return true;
    },
  );
});

test("first release resumes qualification of its staged candidate after a transient qualification failure", async () => {
  const h = mockReleaseHarness({
    app: fitnessApp,
    liveProductionId: null,
    liveProductionSha: null,
    aliasDeploymentId: null,
    stageStates: ["READY"],
    affected: true,
  });
  // Simulate that the prior run already staged dpl_staged and failed smoke check.
  const resumedVercel = async (path, method = "GET", body) => {
    if (path.includes("/v6/deployments")) {
      return {
        deployments: [{ uid: "dpl_staged", created: 20, state: "READY" }],
        pagination: { next: null },
      };
    }
    return h.vercel(path, method, body);
  };
  const result = await releaseVercelInCi(
    {
      app: fitnessApp,
      sha,
      projectConfig,
      recordsContract: 6,
    },
    { ...h, vercel: resumedVercel },
  );
  assert.equal(result.status, "promoted");
  assert.equal(result.deploymentId, "dpl_staged");
  // Must NOT send a second POST /v13/deployments; only POST /promote!
  assert.deepEqual(
    h.posts.map((post) => post.path),
    [`/v10/projects/${projectConfig.projectId}/promote/dpl_staged`],
  );
});

test("never serializes malformed provider deployment IDs into the failure summary artifact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "release-vercel-malformed-id-"));
  try {
    const summaryFile = join(dir, "summary.json");
    const h = mockReleaseHarness({ app: wwwApp, affected: true });
    const badIdVercel = async (path, method = "GET", body) => {
      const res = await h.vercel(path, method, body);
      if (path.startsWith("/v9/")) {
        res.targets = {
          production: {
            id: { leaked: "SECRET_PROVIDER_OBJECT" },
          },
        };
      }
      return res;
    };
    await assert.rejects(
      releaseVercelInCi(
        { app: wwwApp, sha, projectConfig, summaryFile },
        { ...h, vercel: badIdVercel },
      ),
      (error) => {
        assert.equal(error.code, "INVALID_CONFIG");
        return true;
      },
    );
    const raw = await readFile(summaryFile, "utf8");
    assert.equal(raw.includes("SECRET_PROVIDER_OBJECT"), false);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.previousProductionId, null);
    assert.equal(parsed.errorCode, "INVALID_CONFIG");

    // One-element arrays must not pass RegExp.test coercion in summary or stdout.
    const arraySummaryFile = join(dir, "array-summary.json");
    const arrayIdVercel = async (path, method = "GET", body) => {
      const res = await h.vercel(path, method, body);
      if (path.startsWith("/v9/")) {
        res.targets = {
          production: {
            id: ["dpl_array_coercion"],
          },
        };
      }
      return res;
    };
    await assert.rejects(
      releaseVercelInCi(
        { app: wwwApp, sha, projectConfig, summaryFile: arraySummaryFile },
        { ...h, vercel: arrayIdVercel },
      ),
      (error) => {
        assert.equal(error.code, "INVALID_CONFIG");
        return true;
      },
    );
    const arraySummary = JSON.parse(await readFile(arraySummaryFile, "utf8"));
    assert.equal(arraySummary.previousProductionId, null);

    const formatted = formatPublicResult({
      app: "www",
      sha: [sha],
      status: "promoted",
      previousProductionId: ["dpl_prev"],
      deploymentId: ["dpl_next"],
      live: {
        deploymentId: ["dpl_next"],
        domains: [{ domain: ["www.bent.build"], redirect: ["bent.build"] }],
      },
    });
    assert.equal(formatted.sha, null);
    assert.equal(formatted.previousProductionId, null);
    assert.equal(formatted.deploymentId, undefined);
    assert.equal(formatted.live.deploymentId, null);
    assert.deepEqual(formatted.live.domains, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reads page-two reruns, skips queued first-attempt runs without spending budget, and emits history-limit beyond maxRunPages", async () => {
  // 21 queued first-attempt runs spend 0 job lookups and do not trigger history-limit.
  const queuedRuns = Array.from({ length: 21 }, (_, i) => ({
    ...MAIN_RUN,
    id: 800 - i,
    run_attempt: 1,
    status: "queued",
    updated_at: "2026-06-01T08:00:00Z",
  }));
  await checkPriorMutationIntent({
    appName: "fitness",
    currentRunId: 801,
    currentRunAttempt: 1,
    github: async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return { total_count: 21, workflow_runs: queuedRuns };
      }
      throw new Error(`Should not inspect unstarted queued runs: ${path}`);
    },
  });

  // Two-page workflow history: page 1 has 100 runs with run 200 succeeding at T3,
  // page 2 has an older run 10 rerun as 10-2 at T5 > T3 that failed during promote.
  const page1Runs = Array.from({ length: 100 }, (_, i) => ({
    ...MAIN_RUN,
    id: 200 - i,
    run_attempt: 1,
    status: "completed",
    conclusion: i === 0 ? "success" : "skipped",
    created_at: "2026-06-01T02:00:00Z",
    updated_at: i === 0 ? "2026-06-01T03:00:00Z" : "2026-06-01T02:00:00Z",
  }));
  const page2Runs = [
    {
      ...MAIN_RUN,
      id: 10,
      run_attempt: 2,
      status: "completed",
      conclusion: "failure",
      created_at: "2026-05-15T01:00:00Z",
      updated_at: "2026-06-01T05:00:00Z",
    },
  ];
  const twoPageGithub = async (path) => {
    if (path.includes("&page=1")) {
      return { total_count: 101, workflow_runs: page1Runs };
    }
    if (path.includes("&page=2")) {
      return { total_count: 101, workflow_runs: page2Runs };
    }
    if (path.includes("/runs/10/attempts/2/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "failure",
            started_at: "2026-06-01T04:55:00Z",
            completed_at: "2026-06-01T05:00:00Z",
            steps: UNCERTAIN_STEPS,
          },
        ],
      };
    }
    if (path.includes("/runs/10/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "success",
            started_at: "2026-05-15T01:00:00Z",
            completed_at: "2026-05-15T01:05:00Z",
            steps: RELEASED_STEPS,
          },
        ],
      };
    }
    if (path.includes("/runs/200/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "success",
            started_at: "2026-06-01T02:55:00Z",
            completed_at: "2026-06-01T03:00:00Z",
            steps: RELEASED_STEPS,
          },
        ],
      };
    }
    throw new Error(`Unexpected GitHub path: ${path}`);
  };

  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 201,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      github: twoPageGithub,
    }),
    (error) => {
      assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
      assert.match(error.message, /10-2/);
      return true;
    },
  );

  // When maxRunPages is exceeded before covering all runs, emit history-limit.
  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 201,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      github: twoPageGithub,
      maxRunPages: 1,
    }),
    (error) => {
      assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
      assert.match(error.message, new RegExp(HISTORY_LIMIT_TOKEN));
      return true;
    },
  );
});

test("checks incomplete history, preflight no-mutation markers, reconciliation inputs, and first-release recovery", async () => {
  // 1. Empty page 2 with total_count: 102 keeps history incomplete -> emits history-limit.
  const page1Full = Array.from({ length: 100 }, (_, i) => ({
    ...MAIN_RUN,
    id: 1000 - i,
    run_attempt: 1,
    status: "completed",
    conclusion: i === 0 ? "success" : "skipped",
    created_at: i === 99 ? "2026-04-01T00:00:00Z" : "2026-06-01T02:00:00Z",
    updated_at: i === 0 ? "2026-06-01T03:00:00Z" : "2026-06-01T02:00:00Z",
  }));
  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 1001,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      github: async (path) => {
        if (path.endsWith("&page=1"))
          return { total_count: 101, workflow_runs: page1Full };
        if (path.endsWith("&page=2"))
          return { total_count: 100, workflow_runs: [] };
        if (path.includes("/runs/1000/attempts/1/jobs"))
          return {
            total_count: 1,
            jobs: [
              {
                name: "Deploy fitness",
                status: "completed",
                conclusion: "success",
                completed_at: "2026-06-01T03:00:00Z",
                steps: RELEASED_STEPS,
              },
            ],
          };
        assert.fail("A shifting history cannot resolve prior mutation intent");
      },
    }),
    {
      code: "PRIOR_MUTATION_UNRESOLVED",
      message: /history changed while reading its pages/,
    },
  );
  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 1001,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      github: async (path) => {
        if (path.includes("&page=1")) {
          return { total_count: 102, workflow_runs: page1Full };
        }
        if (path.includes("&page=2")) {
          return { total_count: 102, workflow_runs: [] };
        }
        if (path.includes("/runs/1000/attempts/1/jobs")) {
          return {
            total_count: 1,
            jobs: [
              {
                name: "Deploy fitness",
                status: "completed",
                conclusion: "success",
                started_at: "2026-06-01T02:55:00Z",
                completed_at: "2026-06-01T03:00:00Z",
                steps: RELEASED_STEPS,
              },
            ],
          };
        }
        throw new Error(`Unexpected path: ${path}`);
      },
    }),
    (error) => {
      assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
      assert.match(error.message, new RegExp(HISTORY_LIMIT_TOKEN));
      return true;
    },
  );

  // 2a. Long histories stay usable: reading stops once the unread runs are too
  // old to have run after the newest release (GitHub re-runs a run only within
  // 30 days and stops any run after 35).
  const hourMs = 60 * 60 * 1000;
  const newestMs = Date.parse("2026-06-01T03:00:00Z");
  const iso = (ms) => new Date(ms).toISOString();
  const longHistory = ({
    count,
    spacingMs,
    rerun,
    maxJobLookups,
    listed = count,
    reportedTotal = count,
  }) => {
    const pages = [];
    const runAt = (idx) => {
      const createdMs = newestMs - hourMs - idx * spacingMs;
      const rerunHere = rerun?.index === idx;
      return {
        ...MAIN_RUN,
        id: 50_000 - idx,
        run_attempt: rerunHere ? 2 : 1,
        status: "completed",
        conclusion: idx === 0 || rerunHere ? "success" : "skipped",
        created_at: iso(createdMs),
        updated_at: iso(
          rerunHere ? newestMs + hourMs : idx === 0 ? newestMs : createdMs,
        ),
      };
    };
    const github = async (path) => {
      const pageMatch = /&page=(\d+)$/.exec(path);
      if (pageMatch) {
        assert.ok(!path.includes("branch="), "the listing is not capped");
        const page = Number(pageMatch[1]);
        pages.push(page);
        const size = Math.max(0, Math.min(100, listed - (page - 1) * 100));
        const runs = Array.from({ length: size }, (_, i) =>
          runAt((page - 1) * 100 + i),
        );
        return { total_count: reportedTotal, workflow_runs: runs };
      }
      if (path.includes("/runs/50000/attempts/1/jobs")) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "success",
              completed_at: iso(newestMs),
              steps: RELEASED_STEPS,
            },
          ],
        };
      }
      if (rerun && path.includes(`/runs/${50_000 - rerun.index}/attempts/2/`)) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "failure",
              completed_at: iso(newestMs + hourMs),
              steps: UNCERTAIN_STEPS,
            },
          ],
        };
      }
      if (rerun && path.includes(`/runs/${50_000 - rerun.index}/attempts/1/`)) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "failure",
              steps: RETRY_SAFE_STEPS,
            },
          ],
        };
      }
      throw new Error(`Unexpected path: ${path}`);
    };
    const check = () =>
      checkPriorMutationIntent({
        appName: "fitness",
        currentRunId: 50_001,
        currentRunAttempt: 1,
        eventName: "workflow_run",
        github,
        ...(maxJobLookups ? { maxJobLookups } : {}),
      });
    return { check, pages };
  };
  // 5,000 runs two hours apart: about 800 of them fall inside the window.
  const spaced = longHistory({ count: 5_000, spacingMs: 2 * hourMs });
  assert.deepEqual(await spaced.check(), { unresolved: [], reconciled: false });
  assert.deepEqual(spaced.pages, [1, 2, 3, 4, 5, 6, 7, 8]);
  // 1,500 runs inside the window are read to the end.
  const dense = longHistory({ count: 1_500, spacingMs: 60_000 });
  assert.deepEqual(await dense.check(), { unresolved: [], reconciled: false });
  assert.equal(dense.pages.length, 15);
  // A rerun of a run created 60 days earlier is still found and blocks.
  const lateRerun = longHistory({
    count: 5_000,
    spacingMs: 2 * hourMs,
    rerun: { index: 720 },
  });
  await assert.rejects(lateRerun.check(), {
    code: "PRIOR_MUTATION_UNRESOLVED",
    message: /49280-2/,
  });
  // More runs inside the window than the page budget covers leave the history
  // unresolved for an operator.
  const busy = longHistory({ count: 4_000, spacingMs: 30 * 60_000 });
  await assert.rejects(busy.check(), {
    code: "PRIOR_MUTATION_UNRESOLVED",
    message: /history-limit/,
  });
  assert.equal(busy.pages.length, 30);
  // An uncertain attempt found in the budget is reported with the limit.
  const busyFound = longHistory({
    count: 4_000,
    spacingMs: 30 * 60_000,
    rerun: { index: 2_500 },
  });
  await assert.rejects(busyFound.check(), (error) => {
    assert.equal(error.code, "PRIOR_MUTATION_UNRESOLVED");
    assert.match(error.message, /history-limit/);
    assert.match(error.message, /47500-2/);
    return true;
  });
  // A listing that ends early with a mismatched total is unresolved.
  const short = longHistory({
    count: 4_000,
    spacingMs: 30 * 60_000,
    listed: 150,
    reportedTotal: 4_000,
  });
  await assert.rejects(short.check(), {
    code: "PRIOR_MUTATION_UNRESOLVED",
    message: /history-limit/,
  });

  // 2b. A queued rerun outside the page limit can finish long after a recent success.
  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 3001,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      maxRunPages: 1,
      github: async (path) => {
        if (path.includes("&page=1")) {
          const runs = Array.from({ length: 100 }, (_, i) => ({
            ...MAIN_RUN,
            id: 3000 - i,
            run_attempt: 1,
            status: "completed",
            conclusion: i === 0 ? "success" : "skipped",
            created_at:
              i === 99 ? "2026-04-01T00:00:00Z" : "2026-06-01T02:00:00Z",
            updated_at:
              i === 0 ? "2026-06-01T03:00:00Z" : "2026-04-01T00:00:00Z",
          }));
          return { total_count: 1200, workflow_runs: runs };
        }
        if (path.includes("/runs/3000/attempts/1/jobs")) {
          return {
            total_count: 1,
            jobs: [
              {
                name: "Deploy fitness",
                status: "completed",
                conclusion: "success",
                started_at: "2026-06-01T02:55:00Z",
                completed_at: "2026-06-01T03:00:00Z",
                steps: RELEASED_STEPS,
              },
            ],
          };
        }
        throw new Error(`Unexpected path: ${path}`);
      },
    }),
    { code: "PRIOR_MUTATION_UNRESOLVED", message: /history-limit/ },
  );

  // 3. Array-valued reconciledRun is rejected (no String coercion).
  await assert.rejects(
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 4001,
      currentRunAttempt: 1,
      eventName: "workflow_dispatch",
      reconciledRun: ["100-1"],
      github: async () => ({ workflow_runs: [] }),
    }),
    (error) => {
      assert.equal(error.code, "INVALID_INPUT");
      return true;
    },
  );

  // 4. Preflight failure before POST writes no-mutation marker and allows automatic next run.
  const dir = await mkdtemp(join(tmpdir(), "release-vercel-preflight-"));
  try {
    const retryMarker = join(dir, "retry-safe");
    const summaryFile = join(dir, "summary", "fitness.json");
    const hPreflight = mockReleaseHarness({ app: fitnessApp, affected: true });
    await assert.rejects(
      releaseVercelInCi(
        {
          app: fitnessApp,
          sha,
          projectConfig,
          recordsContract: 6,
          retryMarker,
          tempBase: dir,
          summaryFile,
        },
        {
          ...hPreflight,
          qualify: async () => {
            throw new Error("main advanced before stage POST");
          },
        },
      ),
      (error) => {
        assert.equal(error.code, "STAGE_FAILED");
        return true;
      },
    );
    assert.equal(await readFile(retryMarker, "utf8"), "retry-safe\n");
    assert.equal(hPreflight.posts.length, 0);

    // The next run accepts the completed retry check for this failed preflight.
    await checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 5002,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      github: async (path) => {
        if (path.includes("/workflows/deploy-vercel.yml/runs")) {
          return {
            total_count: 1,
            workflow_runs: [
              {
                ...MAIN_RUN,
                id: 5001,
                run_attempt: 1,
                status: "completed",
                updated_at: "2026-06-01T04:00:00Z",
              },
            ],
          };
        }
        if (path.includes("/runs/5001/attempts/1/jobs")) {
          return {
            total_count: 1,
            jobs: [
              {
                name: "Deploy fitness",
                status: "completed",
                conclusion: "failure",
                steps: [
                  {
                    name: RELEASE_STEP_NAME,
                    status: "completed",
                    conclusion: "failure",
                  },
                  {
                    name: RETRY_SAFE_STEP_NAME,
                    status: "completed",
                    conclusion: "success",
                  },
                ],
              },
            ],
          };
        }
        throw new Error(`Unexpected path: ${path}`);
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // 5. Failed (ERROR) and superseded first-release candidates recover without stranding.
  const failed = { id: "dpl_err1", readyState: "ERROR", commitSha: sha };
  const ready = { id: "dpl_oldsha", readyState: "READY", commitSha: prevSha };
  for (const { deployments, blocked = false } of [
    { deployments: [failed] },
    { deployments: [ready] },
    { deployments: [failed, { ...ready, commitSha: sha }] },
    {
      deployments: [{ ...ready, readyState: "BUILDING", state: "READY" }],
      blocked: true,
    },
    { deployments: [{ ...ready, commitSha: undefined }], blocked: true },
  ]) {
    const hFirst = mockReleaseHarness({
      app: fitnessApp,
      liveProductionId: null,
      liveProductionSha: null,
      aliasDeploymentId: null,
      stageStates: ["READY"],
      affected: true,
    });
    let createdNew = false;
    const recoveryVercel = async (path, method = "GET", body) => {
      if (method === "POST" && path === "/v13/deployments") {
        createdNew = true;
        return hFirst.vercel(path, method, body);
      }
      if (path.includes("/v6/deployments")) {
        return {
          deployments: [
            ...(createdNew
              ? [{ uid: "dpl_staged", created: 20, state: "READY" }]
              : []),
            ...deployments.map((entry, index) => ({
              uid: entry.id,
              created: 10 - index,
              state: entry.state ?? entry.readyState,
            })),
          ],
          pagination: { next: null },
        };
      }
      const index = deployments.findIndex((entry) =>
        path.startsWith(`/v13/deployments/${entry.id}?`),
      );
      if (index >= 0) {
        const priorScenario = deployments[index];
        return {
          id: priorScenario.id,
          project: { id: projectConfig.projectId },
          team: { id: projectConfig.teamId },
          name: fitnessApp.project,
          target: "production",
          readyState: priorScenario.readyState,
          nodeVersion: "24.x",
          createdAt: 10 - index,
          gitSource: {
            type: "github",
            sha: priorScenario.commitSha,
            ref: "main",
            repoId: 123,
          },
          meta: {
            githubCommitOrg: "bentbrain",
            githubCommitRepo: "bent-mono",
            githubCommitSha: priorScenario.commitSha,
          },
        };
      }
      return hFirst.vercel(path, method, body);
    };
    const release = releaseVercelInCi(
      {
        app: fitnessApp,
        sha,
        projectConfig,
        recordsContract: 6,
      },
      { ...hFirst, vercel: recoveryVercel },
    );
    if (blocked) {
      await assert.rejects(release, { code: "STAGE_FAILED" });
      assert.equal(hFirst.posts.length, 0);
      continue;
    }
    const res = await release;
    assert.equal(res.status, "promoted");
    assert.equal(res.deploymentId, "dpl_staged");
    assert.deepEqual(
      hFirst.posts.map((post) => post.path),
      [
        "/v13/deployments",
        `/v10/projects/${projectConfig.projectId}/promote/dpl_staged`,
      ],
    );
  }
});

test("an acknowledged stage with a failed retry marker write requires reconciliation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "release-vercel-acknowledged-"));
  try {
    const retryMarker = join(dir, "retry-safe");
    const summaryFile = join(dir, "summary", "fitness.json");
    const config = {
      app: fitnessApp,
      sha,
      projectConfig,
      recordsContract: 6,
      retryMarker,
      tempBase: dir,
      summaryFile,
    };
    const harness = mockReleaseHarness();
    await assert.rejects(
      releaseVercelInCi(config, {
        ...harness,
        vercel: async (path, method, body) => {
          const response = await harness.vercel(path, method, body);
          if (method === "POST" && path === "/v13/deployments") {
            await mkdir(retryMarker, { mode: 0o700 });
          }
          return response;
        },
      }),
      { code: "STAGE_FAILED" },
    );
    assert.equal(harness.posts.length, 1);
    await assert.rejects(readFile(retryMarker), { code: "EISDIR" });
    const summary = JSON.parse(await readFile(summaryFile, "utf8"));
    assert.equal(summary.mutationUncertain, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a superseded job that skipped its release does not settle an earlier uncertain attempt", async () => {
  const history = (latestSteps) => async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs")) {
      return {
        workflow_runs: [
          {
            ...MAIN_RUN,
            id: 31,
            run_attempt: 1,
            status: "completed",
            updated_at: "2026-06-01T03:00:00Z",
          },
          {
            ...MAIN_RUN,
            id: 30,
            run_attempt: 1,
            status: "completed",
            updated_at: "2026-06-01T02:00:00Z",
          },
        ],
      };
    }
    if (path.includes("/runs/31/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "success",
            completed_at: "2026-06-01T03:00:00Z",
            steps: latestSteps,
          },
        ],
      };
    }
    if (path.includes("/runs/30/attempts/1/jobs")) {
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "failure",
            completed_at: "2026-06-01T02:00:00Z",
            steps: UNCERTAIN_STEPS,
          },
        ],
      };
    }
    throw new Error(`Unexpected GitHub path: ${path}`);
  };
  const check = (steps) =>
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 32,
      eventName: "workflow_run",
      github: history(steps),
    });
  await assert.rejects(check(jobSteps("skipped")), {
    code: "PRIOR_MUTATION_UNRESOLVED",
    message: /30-1/,
  });
  // A job without its release step is not a release either.
  await assert.rejects(check([]), { message: /30-1/ });
  assert.deepEqual(await check(RELEASED_STEPS), {
    unresolved: [],
    reconciled: false,
  });
});

test("history checks name the steps deploy-vercel.yml runs, and superseded jobs skip them", async () => {
  const source = await readFile(
    new URL("../.github/workflows/deploy-vercel.yml", import.meta.url),
    "utf8",
  );
  const deploy = source.split("\n  deploy:\n")[1];
  assert.ok(deploy);
  const steps = deploy.split("\n      - ").slice(1);
  const step = (name) => {
    const matches = steps.filter((item) => item.startsWith(`name: ${name}\n`));
    assert.equal(matches.length, 1, name);
    return matches[0];
  };
  assert.ok(steps[0].startsWith(`name: ${CURRENT_MAIN_STEP_NAME}\n`));
  assert.match(step(CURRENT_MAIN_STEP_NAME), /\n        id: current\n/);
  const current = "if: steps.current.outputs.is_current_main == 'true'";
  for (const name of [
    "Recheck exact-head release qualification before using Vercel credentials",
    RELEASE_STEP_NAME,
  ])
    assert.ok(step(name).includes(`\n        ${current}\n`), name);
  assert.match(step(RELEASE_STEP_NAME), /\n        id: release\n/);
  // Only a manual dispatch can supersede a rollback.
  assert.ok(
    deploy.includes(
      "\n      SUPERSEDE_ROLLBACK: ${{ github.event_name == 'workflow_dispatch' && inputs.supersede_rollback }}\n",
    ),
  );
  assert.ok(
    step(RELEASE_STEP_NAME).includes(
      '\n          if [ "$SUPERSEDE_ROLLBACK" = "true" ]; then\n            args+=(--supersede-rollback)\n          fi\n',
    ),
  );
  assert.match(
    step(RETRY_SAFE_STEP_NAME),
    /if: failure\(\) && steps\.release\.outcome == 'failure'/,
  );
});

test("runs from other refs neither settle nor block Vercel releases", async () => {
  const history = (branch) => async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs"))
      return {
        workflow_runs: [
          {
            ...MAIN_RUN,
            head_branch: branch,
            id: 41,
            run_attempt: 1,
            status: "completed",
            updated_at: "2026-06-01T03:00:00Z",
          },
          {
            ...MAIN_RUN,
            id: 40,
            run_attempt: 1,
            status: "completed",
            updated_at: "2026-06-01T02:00:00Z",
          },
        ],
      };
    const id = /\/runs\/(\d+)\//.exec(path)?.[1];
    return {
      total_count: 1,
      jobs: [
        id === "41"
          ? {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "success",
              completed_at: "2026-06-01T03:00:00Z",
              steps: RELEASED_STEPS,
            }
          : {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "failure",
              completed_at: "2026-06-01T02:00:00Z",
              steps: UNCERTAIN_STEPS,
            },
      ],
    };
  };
  const check = (branch) =>
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 42,
      eventName: "workflow_run",
      github: history(branch),
    });
  assert.deepEqual(await check("main"), { unresolved: [], reconciled: false });
  await assert.rejects(check("feature"), {
    code: "PRIOR_MUTATION_UNRESOLVED",
    message: /40-1/,
  });
});

test("a long rollback pause or queue backlog still reaches the last release", async () => {
  const failures = Array.from({ length: 40 }, (_, i) => ({
    ...MAIN_RUN,
    id: 700 - i,
    run_attempt: 1,
    status: "completed",
    created_at: "2026-06-02T00:00:00Z",
    updated_at: `2026-06-02T${String(23 - Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "00" : "30"}:00Z`,
  }));
  const runs = [
    ...failures,
    {
      ...MAIN_RUN,
      id: 600,
      run_attempt: 1,
      status: "completed",
      created_at: "2026-06-01T00:00:00Z",
      updated_at: "2026-06-01T01:00:00Z",
    },
  ];
  const github = async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs"))
      return { total_count: runs.length, workflow_runs: runs };
    const id = Number(/\/runs\/(\d+)\//.exec(path)?.[1]);
    if (id === 600)
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "success",
            completed_at: "2026-06-01T01:00:00Z",
            steps: RELEASED_STEPS,
          },
        ],
      };
    // Refused (for example PRODUCTION_ROLLED_BACK) or superseded, never mutating.
    return {
      total_count: 1,
      jobs: [
        {
          name: "Deploy fitness",
          status: "completed",
          conclusion: id % 2 ? "failure" : "success",
          steps: id % 2 ? RETRY_SAFE_STEPS : jobSteps("skipped"),
        },
      ],
    };
  };
  assert.deepEqual(
    await checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 701,
      eventName: "workflow_dispatch",
      github,
    }),
    { unresolved: [], reconciled: false },
  );
});

test("lookups wait for runs a later page could put ahead of them", async () => {
  // Page one holds 100 recent runs of other apps. Page two holds an older
  // run whose Fitness rerun finished after all of them.
  const pageOne = Array.from({ length: 100 }, (_, i) => ({
    ...MAIN_RUN,
    id: 900 - i,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    created_at: "2026-06-02T00:00:00Z",
    updated_at: `2026-06-02T0${Math.floor(i / 20)}:${String(i % 20).padStart(2, "0")}:00Z`,
  }));
  const rerun = {
    ...MAIN_RUN,
    id: 700,
    run_attempt: 2,
    status: "completed",
    conclusion: "success",
    created_at: "2026-06-01T00:00:00Z",
    updated_at: "2026-06-03T00:00:00Z",
  };
  const lookups = [];
  const github = async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs")) {
      const page = Number(/&page=(\d+)$/.exec(path)[1]);
      return {
        total_count: 101,
        workflow_runs: page === 1 ? pageOne : page === 2 ? [rerun] : [],
      };
    }
    lookups.push(path);
    if (path.includes("/runs/700/attempts/2/"))
      return {
        total_count: 1,
        jobs: [
          {
            name: "Deploy fitness",
            status: "completed",
            conclusion: "success",
            completed_at: "2026-06-03T00:00:00Z",
            steps: RELEASED_STEPS,
          },
        ],
      };
    return {
      total_count: 1,
      jobs: [
        { name: "Deploy www", status: "completed", conclusion: "success" },
      ],
    };
  };
  assert.deepEqual(
    await checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 901,
      eventName: "workflow_run",
      github,
    }),
    { unresolved: [], reconciled: false },
  );
  assert.equal(lookups.length, 1);
});

const rollback = {
  fromDeploymentId: "dpl_bad",
  toDeploymentId: "dpl_previous",
  jobStatus: "succeeded",
  requestedAt: 2,
  type: "rollback",
};

test("a Vercel instant rollback pauses automatic releases of that app until a dispatch supersedes it", async () => {
  // Vercel sets lastRollbackTarget on promotions too; only the alias request type tells.
  assert.equal(isProductionRolledBack({}), false);
  assert.equal(
    isProductionRolledBack({
      lastRollbackTarget: { toDeploymentId: "dpl_previous" },
      lastAliasRequest: { ...rollback, type: "promote" },
    }),
    false,
  );
  assert.equal(isProductionRolledBack({ lastAliasRequest: rollback }), true);
  assert.equal(
    isProductionRolledBack({ lastAliasRequest: { jobStatus: "succeeded" } }),
    true,
  );

  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  for (const [affected, force] of [
    [true, false],
    [false, false],
    [false, true],
  ]) {
    const h = mockReleaseHarness({ lastAliasRequest: rollback, affected });
    await assert.rejects(
      releaseVercelInCi(
        { ...options, force, eventName: "workflow_run", currentRunId: 5 },
        h,
      ),
      { code: "PRODUCTION_ROLLED_BACK", message: /supersede_rollback/ },
    );
    assert.deepEqual(h.posts, []);
    assert.deepEqual(h.rangeChecks, []);
  }

  const automatic = mockReleaseHarness({ lastAliasRequest: rollback });
  await assert.rejects(
    releaseVercelInCi(
      {
        ...options,
        supersedeRollback: true,
        eventName: "workflow_run",
        currentRunId: 5,
      },
      automatic,
    ),
    { code: "INVALID_INPUT" },
  );
  assert.deepEqual(automatic.posts, []);

  // Superseding releases even when main's inputs match the rolled-back deployment.
  const dispatched = mockReleaseHarness({
    lastAliasRequest: rollback,
    affected: false,
  });
  const result = await releaseVercelInCi(
    {
      ...options,
      supersedeRollback: true,
      eventName: "workflow_dispatch",
      currentRunId: 5,
    },
    dispatched,
  );
  assert.equal(result.status, "promoted");
  assert.equal(dispatched.posts.length, 2);
  // The superseding release still checks every pull request it adds.
  // Once before staging, then at both qualifications of promotion admission.
  assert.deepEqual(
    dispatched.rangeChecks,
    Array(3).fill({ app: "fitness", previous: prevSha, sha }),
  );
});

test("an alias change after the check, such as a rollback to the same deployment, stops the release", async () => {
  for (const [initial, supersedeRollback] of [
    [{ ...rollback, type: "promote", requestedAt: 1 }, false],
    [rollback, true],
  ]) {
    const h = mockReleaseHarness({ lastAliasRequest: initial });
    let projectReads = 0;
    const vercel = async (path, method = "GET", body) => {
      const reply = await h.vercel(path, method, body);
      if (method === "GET" && path.startsWith("/v9/projects/")) {
        projectReads++;
        // Production went elsewhere and was rolled back to the same deployment.
        if (h.posts.length > 0)
          return {
            ...reply,
            lastAliasRequest: { ...rollback, requestedAt: 9 },
          };
      }
      return reply;
    };
    await assert.rejects(
      releaseVercelInCi(
        {
          app: fitnessApp,
          sha,
          projectConfig,
          recordsContract: 6,
          supersedeRollback,
          eventName: "workflow_dispatch",
        },
        { ...h, vercel },
      ),
      // Admission refuses before the promote request, so nothing is uncertain.
      { code: "PROMOTE_FAILED" },
    );
    assert.ok(projectReads > 0);
    assert.equal(h.posts.length, 1);
    assert.equal(h.wasPromoted(), false);
  }
});

test("a release checks every pull request between live production and the release commit before staging", async () => {
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  const released = mockReleaseHarness();
  assert.equal((await releaseVercelInCi(options, released)).status, "promoted");
  // Once before staging, then at both qualifications of promotion admission.
  assert.deepEqual(
    released.rangeChecks,
    Array(3).fill({ app: "fitness", previous: prevSha, sha }),
  );

  const skipped = mockReleaseHarness({ affected: false });
  assert.equal((await releaseVercelInCi(options, skipped)).status, "skipped");
  assert.deepEqual(skipped.rangeChecks, []);

  const refused = mockReleaseHarness();
  await assert.rejects(
    releaseVercelInCi(options, {
      ...refused,
      checkRange: async () => {
        throw new QualificationError(
          "Pull request #10 in this release: The pull request lacks its exact-head independent review evidence.",
        );
      },
    }),
    {
      code: "REVIEW_CHECK_FAILED",
      message: /^Pull request #10 in this release: /,
    },
  );
  assert.deepEqual(refused.posts, []);

  const unexpected = mockReleaseHarness();
  await assert.rejects(
    releaseVercelInCi(options, {
      ...unexpected,
      checkRange: async () => {
        throw new Error("https://api.github.com/private-detail");
      },
    }),
    {
      code: "REVIEW_CHECK_FAILED",
      message: "The pull requests this release adds could not be checked.",
    },
  );

  const unknownLive = mockReleaseHarness({ liveProductionSha: "unknown" });
  await assert.rejects(releaseVercelInCi(options, unknownLive), {
    code: "REVIEW_CHECK_FAILED",
    message: /live production commit is unknown/,
  });
  assert.deepEqual(unknownLive.posts, []);
});

test("the range starts only from a live deployment whose Git source matches its metadata", async () => {
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  // Metadata names the release commit, but production was built from an older one.
  const forged = mockReleaseHarness({
    liveProductionSha: sha,
    liveSourceSha: prevSha,
  });
  await assert.rejects(releaseVercelInCi(options, forged), {
    code: "REVIEW_CHECK_FAILED",
    message: /live production commit is unknown/,
  });
  assert.deepEqual(forged.rangeChecks, []);
  assert.deepEqual(forged.posts, []);

  const older = "5".repeat(40);
  const mismatched = mockReleaseHarness({ liveSourceSha: older });
  await assert.rejects(releaseVercelInCi(options, mismatched), {
    code: "REVIEW_CHECK_FAILED",
  });
  assert.deepEqual(mismatched.posts, []);

  const unreadable = mockReleaseHarness();
  await assert.rejects(
    releaseVercelInCi(options, {
      ...unreadable,
      vercel: async (path, method, body) => {
        if (path.startsWith("/v13/deployments/dpl_previous"))
          throw new Error("network reset");
        return unreadable.vercel(path, method, body);
      },
    }),
    { code: "REVIEW_CHECK_FAILED" },
  );
  assert.deepEqual(unreadable.posts, []);
});

test("the range also starts from each commit a production domain still serves", async () => {
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  // The project's production target moved to a newer commit, while a domain
  // still serves an older deployment that the promotion will replace.
  const newer = "5".repeat(40);
  const served = mockReleaseHarness({
    liveProductionSha: newer,
    aliasDeploymentId: "dpl_older",
  });
  assert.equal((await releaseVercelInCi(options, served)).status, "promoted");
  // Before staging, then at both qualifications of promotion admission.
  assert.deepEqual(
    served.rangeChecks,
    Array(3)
      .fill([
        { app: "fitness", previous: newer, sha },
        { app: "fitness", previous: prevSha, sha },
      ])
      .flat(),
  );

  // A served deployment that isn't a verified production Git deployment of
  // the project stops the release.
  const malformed = mockReleaseHarness({
    aliasDeploymentId: "not-a-deployment",
  });
  await assert.rejects(releaseVercelInCi(options, malformed), {
    code: "REVIEW_CHECK_FAILED",
    message: /production domain serves a deployment whose commit is unknown/,
  });
  assert.deepEqual(malformed.rangeChecks, []);
  assert.deepEqual(malformed.posts, []);
  // A domain read that fails for any reason but a confirmed missing alias
  // stops the release.
  const unreadable = mockReleaseHarness();
  await assert.rejects(
    releaseVercelInCi(options, {
      ...unreadable,
      vercel: async (path, method, body) => {
        if (path.startsWith("/v4/aliases/"))
          throw Object.assign(
            new Error("Vercel request failed with HTTP 500"),
            {
              status: 500,
            },
          );
        return unreadable.vercel(path, method, body);
      },
    }),
    {
      code: "REVIEW_CHECK_FAILED",
      message: /production domain's deployment could not be read/,
    },
  );
  assert.deepEqual(unreadable.posts, []);
  // A successful alias reply must name a deployment: only a missing alias
  // marks a domain unassigned, with or without a production target.
  for (const liveProductionId of ["dpl_previous", null]) {
    const blank = mockReleaseHarness({
      liveProductionId,
      aliasDeploymentId: "dpl_older",
    });
    await assert.rejects(
      releaseVercelInCi(options, {
        ...blank,
        vercel: async (path, method, body) => {
          const reply = await blank.vercel(path, method, body);
          return path.startsWith("/v4/aliases/")
            ? { ...reply, deploymentId: null }
            : reply;
        },
      }),
      {
        code: "REVIEW_CHECK_FAILED",
        message:
          /production domain serves a deployment whose commit is unknown/,
      },
    );
    assert.deepEqual(blank.rangeChecks, []);
    assert.deepEqual(blank.posts, []);
  }
  // A domain Vercel confirms has no alias serves nothing.
  const unassigned = mockReleaseHarness({ aliasDeploymentId: null });
  assert.equal(
    (await releaseVercelInCi(options, unassigned)).status,
    "promoted",
  );
  assert.deepEqual(
    unassigned.rangeChecks,
    Array(3).fill({ app: "fitness", previous: prevSha, sha }),
  );
  const foreign = mockReleaseHarness({ aliasDeploymentId: "dpl_older" });
  await assert.rejects(
    releaseVercelInCi(options, {
      ...foreign,
      vercel: async (path, method, body) => {
        const reply = await foreign.vercel(path, method, body);
        return path.startsWith("/v13/deployments/dpl_older")
          ? { ...reply, target: "preview" }
          : reply;
      },
    }),
    { code: "REVIEW_CHECK_FAILED" },
  );
  assert.deepEqual(foreign.posts, []);
});

test("the range covers every production domain of the Vercel project", async () => {
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  const newer = "5".repeat(40);
  const domainsPath = `/v9/projects/${projectConfig.projectId}/domains?`;
  const bothStarts = Array(3)
    .fill([
      { app: "fitness", previous: newer, sha },
      { app: "fitness", previous: prevSha, sha },
    ])
    .flat();

  // A production domain deployments.json doesn't list still serves an older
  // deployment, and promotion would move it too.
  const unlisted = mockReleaseHarness({
    liveProductionSha: newer,
    extraDomains: ["older.example.bent.build"],
    extraAliasDeploymentId: "dpl_older",
  });
  assert.equal((await releaseVercelInCi(options, unlisted)).status, "promoted");
  assert.deepEqual(unlisted.rangeChecks, bothStarts);

  // The same domain on a later page of the project's domains.
  const paged = mockReleaseHarness({
    liveProductionSha: newer,
    extraDomains: ["older.example.bent.build"],
    extraAliasDeploymentId: "dpl_older",
  });
  const pageQueries = [];
  assert.equal(
    (
      await releaseVercelInCi(options, {
        ...paged,
        vercel: async (path, method, body) => {
          const reply = await paged.vercel(path, method, body);
          if (!path.startsWith(domainsPath)) return reply;
          const until = new URLSearchParams(path.slice(domainsPath.length)).get(
            "until",
          );
          pageQueries.push(until);
          const [first, ...rest] = reply.domains;
          return until === null
            ? { domains: [first], pagination: { count: 1, next: 1700 } }
            : { domains: rest, pagination: { count: rest.length, next: null } };
        },
      })
    ).status,
    "promoted",
  );
  assert.deepEqual(paged.rangeChecks, bothStarts);
  assert.ok(pageQueries.includes("1700"));

  // Branch and custom-environment domains don't receive production.
  const branch = mockReleaseHarness();
  assert.equal(
    (
      await releaseVercelInCi(options, {
        ...branch,
        vercel: async (path, method, body) => {
          if (path.startsWith("/v4/aliases/preview.example.bent.build"))
            throw Object.assign(new Error("HTTP 500"), { status: 500 });
          const reply = await branch.vercel(path, method, body);
          return path.startsWith(domainsPath)
            ? {
                ...reply,
                domains: [
                  ...reply.domains,
                  { name: "preview.example.bent.build", gitBranch: "preview" },
                  {
                    name: "staging.example.bent.build",
                    customEnvironmentId: "env_fixture",
                  },
                ],
              }
            : reply;
        },
      })
    ).status,
    "promoted",
  );

  // A listed domain missing from Vercel, an unreadable domain list, or a
  // page that never ends stops the release before staging.
  for (const [reply, message] of [
    [
      { domains: [], pagination: { next: null } },
      /missing from its Vercel project/,
    ],
    [null, /production domains could not be read/],
    [
      { domains: [{ name: "fitness.bent.build" }], pagination: { next: 1700 } },
      /production domains could not be read/,
    ],
    [{ pagination: { next: null } }, /production domains could not be read/],
    // A full page without pagination metadata doesn't end the list.
    [
      {
        domains: Array.from({ length: 100 }, (_, index) =>
          index === 0
            ? { name: "fitness.bent.build" }
            : { name: `alias-${index}.example.bent.build` },
        ),
      },
      /production domains could not be read/,
    ],
    [
      { domains: [{ name: "fitness.bent.build" }], pagination: {} },
      /production domains could not be read/,
    ],
  ]) {
    const refused = mockReleaseHarness();
    await assert.rejects(
      releaseVercelInCi(options, {
        ...refused,
        vercel: async (path, method, body) => {
          if (!path.startsWith(domainsPath))
            return refused.vercel(path, method, body);
          if (reply === null) throw new Error("network reset");
          return typeof reply === "function" ? reply() : structuredClone(reply);
        },
      }),
      { code: "REVIEW_CHECK_FAILED", message },
    );
    assert.deepEqual(refused.rangeChecks, []);
    assert.deepEqual(refused.posts, []);
  }

  // Pages that keep coming past the page limit stop the release too.
  let cursor = 1700;
  const endless = mockReleaseHarness();
  await assert.rejects(
    releaseVercelInCi(options, {
      ...endless,
      vercel: async (path, method, body) =>
        path.startsWith(domainsPath)
          ? {
              domains: [{ name: "fitness.bent.build" }],
              pagination: { next: cursor++ },
            }
          : endless.vercel(path, method, body),
    }),
    {
      code: "REVIEW_CHECK_FAILED",
      message: /production domains could not be read/,
    },
  );
  assert.deepEqual(endless.posts, []);

  // A cursor that returns to an earlier page stops the release at once.
  const cycling = mockReleaseHarness();
  const cycle = [1700, 1800, 1700];
  let domainReads = 0;
  await assert.rejects(
    releaseVercelInCi(options, {
      ...cycling,
      vercel: async (path, method, body) =>
        path.startsWith(domainsPath)
          ? {
              domains: [{ name: "fitness.bent.build" }],
              pagination: { next: cycle[domainReads++ % cycle.length] },
            }
          : cycling.vercel(path, method, body),
    }),
    {
      code: "REVIEW_CHECK_FAILED",
      message: /production domains could not be read/,
    },
  );
  assert.equal(domainReads, 3);
  assert.deepEqual(cycling.posts, []);

  // A production domain added while the candidate builds stops promotion.
  const added = mockReleaseHarness();
  let staged = false;
  await assert.rejects(
    releaseVercelInCi(options, {
      ...added,
      vercel: async (path, method, body) => {
        if (method === "POST" && path === "/v13/deployments") staged = true;
        const reply = await added.vercel(path, method, body);
        return staged && path.startsWith(domainsPath)
          ? {
              ...reply,
              domains: [...reply.domains, { name: "older.example.bent.build" }],
            }
          : reply;
      },
    }),
    {
      code: "REVIEW_CHECK_FAILED",
      message: /production domains of fitness changed during the release/,
    },
  );
  assert.equal(added.wasPromoted(), false);
});

test("without a production target, the range starts from each served deployment", async () => {
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  const served = mockReleaseHarness({
    liveProductionId: null,
    aliasDeploymentId: "dpl_older",
  });
  await releaseVercelInCi(options, served).catch(() => {});
  assert.ok(served.rangeChecks.length > 0);
  for (const check of served.rangeChecks)
    assert.deepEqual(check, { app: "fitness", previous: prevSha, sha });
});

test("a production domain that moves during the build stops promotion", async () => {
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  const moved = mockReleaseHarness();
  let staged = false;
  await assert.rejects(
    releaseVercelInCi(options, {
      ...moved,
      vercel: async (path, method, body) => {
        const reply = await moved.vercel(path, method, body);
        if (method === "POST" && path === "/v13/deployments") staged = true;
        return staged &&
          !moved.wasPromoted() &&
          path.startsWith("/v4/aliases/") &&
          reply?.redirect === null
          ? { ...reply, deploymentId: "dpl_older" }
          : reply;
      },
    }),
    {
      code: "REVIEW_CHECK_FAILED",
      message: /production domains of fitness changed during the release/,
    },
  );
  assert.equal(moved.wasPromoted(), false);
});

test("promotion reads main and Quality after walking the release range", async () => {
  const h = mockReleaseHarness();
  const events = [];
  const result = await releaseVercelInCi(
    { app: fitnessApp, sha, projectConfig, recordsContract: 6 },
    {
      ...h,
      qualify: async (commit) => {
        events.push("qualify");
        return h.qualify(commit);
      },
      checkRange: async (input) => {
        events.push("range");
        return h.checkRange(input);
      },
      vercel: async (path, method, body) => {
        if (method === "POST")
          events.push(path.includes("/promote/") ? "promote" : "stage");
        return h.vercel(path, method, body);
      },
    },
  );
  assert.equal(result.status, "promoted");
  const promotion = events.slice(events.indexOf("stage") + 1);
  // Admission qualifies twice; each range walk comes before its Quality read.
  assert.deepEqual(promotion.slice(-5), [
    "range",
    "qualify",
    "range",
    "qualify",
    "promote",
  ]);
});

test("a review withdrawn while the candidate builds stops promotion", async () => {
  const h = mockReleaseHarness();
  let calls = 0;
  await assert.rejects(
    releaseVercelInCi(
      { app: fitnessApp, sha, projectConfig, recordsContract: 6 },
      {
        ...h,
        checkRange: async () => {
          calls++;
          if (calls > 1)
            throw new QualificationError(
              "Pull request #10 in this release: The pull request lacks its exact-head independent review evidence.",
            );
          return [];
        },
      },
    ),
    { code: "REVIEW_CHECK_FAILED", message: /^Pull request #10/ },
  );
  assert.equal(h.posts.length, 1);
  assert.equal(h.wasPromoted(), false);
});

test("a first release checks its own commit's changes at the check and at promotion", async () => {
  const firstRelease = {
    app: fitnessApp,
    liveProductionId: null,
    liveProductionSha: null,
    aliasDeploymentId: null,
    stageStates: ["READY"],
    affected: true,
  };
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  const h = mockReleaseHarness(firstRelease);
  assert.equal((await releaseVercelInCi(options, h)).status, "promoted");
  assert.ok(h.rangeChecks.length >= 2);
  assert.ok(
    h.rangeChecks.every(
      (check) => check.previous === null && check.sha === sha,
    ),
  );

  const refused = mockReleaseHarness(firstRelease);
  await assert.rejects(
    releaseVercelInCi(options, {
      ...refused,
      checkRange: async () => {
        throw new QualificationError(
          "Pull request #13 in this release: The pull request lacks its exact-head independent review evidence.",
        );
      },
    }),
    { code: "REVIEW_CHECK_FAILED", message: /#13/ },
  );
  assert.deepEqual(refused.posts, []);
});

test("a promotion that turns automatic domain assignment back on turns it off again", async () => {
  const options = { app: fitnessApp, sha, projectConfig, recordsContract: 6 };
  const restored = mockReleaseHarness({ autoAssignAfterPromote: true });
  assert.equal((await releaseVercelInCi(options, restored)).status, "promoted");
  assert.deepEqual(restored.patches, [
    {
      path: `/v9/projects/${projectConfig.projectId}`,
      body: { autoAssignCustomDomains: false },
    },
  ]);

  // Every promotion waits for its own alias request, then turns assignment
  // off even when reads lag and still show it off.
  const lagging = mockReleaseHarness({
    autoAssignAfterPromote: true,
    promotePending: true,
  });
  const order = [];
  let caughtUp = false;
  assert.equal(
    (
      await releaseVercelInCi(options, {
        ...lagging,
        sleep: async (ms) => {
          if (lagging.wasPromoted()) {
            order.push("sleep");
            caughtUp = true;
          }
          return lagging.sleep(ms);
        },
        vercel: async (path, method, body) => {
          if (method === "PATCH")
            order.push(caughtUp ? "patch" : "early-patch");
          const reply = await lagging.vercel(path, method, body);
          if (!lagging.wasPromoted() || !path.startsWith("/v9/projects/"))
            return reply;
          return caughtUp
            ? {
                ...reply,
                lastAliasRequest: {
                  ...reply.lastAliasRequest,
                  jobStatus: "succeeded",
                },
              }
            : {
                ...reply,
                autoAssignCustomDomains: false,
                lastAliasRequest: {
                  type: "promote",
                  jobStatus: "succeeded",
                  toDeploymentId: "dpl_previous",
                },
              };
        },
      })
    ).status,
    "promoted",
  );
  assert.deepEqual(order, ["sleep", "patch"]);
  assert.equal(lagging.patches.length, 1);

  // A setting that stays on is never reported as a successful release.
  const stuck = mockReleaseHarness({
    autoAssignAfterPromote: true,
    restoreIgnored: true,
  });
  // The promotion step itself fails, before live verification.
  await assert.rejects(releaseVercelInCi(options, stuck), {
    code: "PROMOTE_FAILED",
  });
  assert.equal(stuck.patches.length, 1);

  // A promotion whose reply is lost still turns the setting off, and the run
  // stays unresolved for an operator.
  const lost = mockReleaseHarness({
    autoAssignAfterPromote: true,
    promoteReplyLost: true,
  });
  await assert.rejects(releaseVercelInCi(options, lost), {
    code: "PROMOTE_FAILED",
  });
  assert.equal(lost.wasPromoted(), true);
  assert.deepEqual(lost.patches, [
    {
      path: `/v9/projects/${projectConfig.projectId}`,
      body: { autoAssignCustomDomains: false },
    },
  ]);

  // After a lost reply, the restore waits for the promotion's alias request
  // to finish and turns assignment off even when a stale read shows it off.
  const pending = mockReleaseHarness({
    autoAssignAfterPromote: true,
    promoteReplyLost: true,
    promotePending: true,
  });
  const events = [];
  let settled = false;
  await assert.rejects(
    releaseVercelInCi(options, {
      ...pending,
      sleep: async (ms) => {
        if (pending.wasPromoted()) {
          events.push("sleep");
          settled = true;
        }
        return pending.sleep(ms);
      },
      vercel: async (path, method, body) => {
        if (method === "PATCH") events.push(settled ? "patch" : "early-patch");
        const reply = await pending.vercel(path, method, body);
        if (!pending.wasPromoted() || !path.startsWith("/v9/projects/"))
          return reply;
        // Every read lags behind and shows assignment off, and until the
        // promotion settles, the previous request.
        return {
          ...reply,
          autoAssignCustomDomains: false,
          lastAliasRequest: settled
            ? { ...reply.lastAliasRequest, jobStatus: "succeeded" }
            : {
                type: "promote",
                jobStatus: "succeeded",
                toDeploymentId: "dpl_previous",
              },
        };
      },
    }),
    { code: "PROMOTE_FAILED" },
  );
  assert.deepEqual(events, ["sleep", "patch"]);
  assert.equal(pending.patches.length, 1);

  // A failed restore leaves the promotion's own error in place.
  const lostStuck = mockReleaseHarness({
    autoAssignAfterPromote: true,
    promoteReplyLost: true,
    restoreIgnored: true,
  });
  await assert.rejects(releaseVercelInCi(options, lostStuck), {
    code: "PROMOTE_FAILED",
  });
  assert.equal(lostStuck.patches.length, 1);
});
