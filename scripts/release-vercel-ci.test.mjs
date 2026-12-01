import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  automationBypassSecret,
  checkPriorMutationIntent,
  formatPublicResult,
  HISTORY_LIMIT_TOKEN,
  normalizeHttpsOrigin,
  PROMOTE_NO_MUTATION_STEP_NAME,
  PROMOTE_STEP_NAME,
  QUALIFY_JOB_NAME,
  qualifyStagedDeployment,
  releaseVercelInCi,
  resolveProjectConfig,
  STAGE_NO_MUTATION_STEP_NAME,
  STAGE_STEP_NAME,
  verifyLiveProduction,
} from "./release-vercel-ci.mjs";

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
  stageStates = ["BUILDING", "READY"],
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
  let stateIdx = 0;
  let stagedCreated = false;
  let promoted = false;
  let currentAliasId = aliasDeploymentId;
  let currentSecondaryAliasId = secondaryAliasDeploymentId;
  let clock = Date.now() - 120_000;

  const vercel = async (path, method = "GET", body) => {
    if (method === "POST") {
      posts.push({ path, body });
      if (path === "/v13/deployments") {
        stagedCreated = true;
        return { id: "dpl_staged", secretBlob: "never-leak-raw-vercel-body" };
      }
      if (
        path === `/v10/projects/${projectConfig.projectId}/promote/dpl_staged`
      ) {
        if (promoteFails) throw new Error("uncertain network timeout");
        promoted = true;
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
        return { promoted: true };
      }
    }
    if (path.startsWith("/v9/")) return structuredClone(project);
    if (path.startsWith("/v4/aliases/")) {
      const domain = decodeURIComponent(path.slice("/v4/aliases/".length));
      const isSecondary = domain === "bent.build";
      return {
        alias: domain,
        deploymentId: isSecondary ? currentSecondaryAliasId : currentAliasId,
        projectId: projectConfig.projectId,
        redirect: isSecondary ? "www.bent.build" : null,
      };
    }
    if (path.startsWith("/v13/deployments/dpl_staged")) {
      const readyState =
        stageStates[Math.min(stateIdx++, stageStates.length - 1)];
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
      return {
        id: currentAliasId,
        meta: { githubCommitSha: prevSha },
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
    fetches,
    vercel,
    github: async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return { workflow_runs: [] };
      }
      throw new Error(`Unexpected GitHub path: ${path}`);
    },
    fetchImpl,
    qualify: async () => ({
      sha,
      qualityRunId: 42,
      qualityAttempt: 1,
      pullRequest: 167,
    }),
    checkout: async () => {},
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
    aliasDeploymentId: "dpl_old",
    affected: true,
  });
  let projectReads = 0;
  const projectPaths = [];
  const settlingVercel = async (path, method, body) => {
    if (path.startsWith("/v9/") && method === undefined) {
      projectPaths.push(path);
      projectReads++;
      if (projectReads === 1) {
        const res = await h.vercel(path, method, body);
        return {
          ...res,
          lastAliasRequest: { jobStatus: "pending" },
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
        lastAliasRequest: { jobStatus: "succeeded" },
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
            { id: 103, run_attempt: 1, status: "queued" },
            { id: 102, run_attempt: 1, status: "in_progress" },
            { id: 101, run_attempt: 1, status: "completed" },
            { id: 100, run_attempt: 1, status: "completed" },
            { id: 99, run_attempt: 1, status: "completed" },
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
              steps: [
                {
                  name: STAGE_STEP_NAME,
                  status: "completed",
                  conclusion: "skipped",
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
      if (path.includes("/runs/100/attempts/1/jobs")) {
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
                  conclusion: "failure",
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
      if (path.includes("/runs/99/attempts/1/jobs")) {
        return {
          total_count: 1,
          jobs: [
            {
              name: "Deploy fitness",
              status: "completed",
              conclusion: "success",
              steps: [],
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
            { id: 100, run_attempt: 2, status: "in_progress" },
            { id: 99, run_attempt: 1, status: "completed" },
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

test("allows automatic retry after a non-mutating qualification failure and supports phased execution", async () => {
  const dir = await mkdtemp(join(tmpdir(), "release-vercel-phased-"));
  try {
    const nonMutatingHistory = async (path) => {
      if (path.includes("/workflows/deploy-vercel.yml/runs")) {
        return {
          workflow_runs: [
            { id: 202, run_attempt: 1, status: "in_progress" },
            { id: 201, run_attempt: 1, status: "in_progress" },
            { id: 200, run_attempt: 1, status: "completed" },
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

    const stateFile = join(dir, "state", "fitness.json");
    const summaryFile = join(dir, "summary", "fitness.json");
    const h = mockReleaseHarness({ app: fitnessApp, affected: true });
    const common = {
      app: fitnessApp,
      sha,
      projectConfig,
      recordsContract: 6,
      stateFile,
      summaryFile,
      currentRunId: 202,
      currentRunAttempt: 1,
      eventName: "workflow_run",
    };
    const deps = { ...h, github: nonMutatingHistory };

    const checked = await releaseVercelInCi(
      { ...common, phase: "check" },
      deps,
    );
    assert.equal(checked.status, "deploy-required");

    const staged = await releaseVercelInCi({ ...common, phase: "stage" }, deps);
    assert.equal(staged.status, "staged");
    assert.equal(staged.deploymentId, "dpl_staged");

    const qualified = await releaseVercelInCi(
      { ...common, phase: "qualify" },
      deps,
    );
    assert.equal(qualified.status, "qualified");

    const promoted = await releaseVercelInCi(
      { ...common, phase: "promote" },
      deps,
    );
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
            id: 103,
            run_attempt: 1,
            status: "in_progress",
            created_at: "2026-06-01T06:00:00Z",
            ...(omitUpdatedAt ? {} : { updated_at: "2026-06-01T06:00:00Z" }),
          },
          {
            id: 102,
            run_attempt: 1,
            status: "completed",
            created_at: "2026-06-01T02:50:00Z",
            ...(omitUpdatedAt ? {} : { updated_at: t3 }),
          },
          {
            id: 101,
            run_attempt: 2,
            status: "completed",
            created_at: "2026-06-01T01:50:00Z",
            ...(omitUpdatedAt ? {} : { updated_at: t5 }),
          },
          {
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
            steps: [
              {
                name: STAGE_STEP_NAME,
                status: "completed",
                conclusion: "success",
              },
              {
                name: PROMOTE_STEP_NAME,
                status: "completed",
                conclusion: "failure",
              },
            ],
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
            steps: [
              {
                name: STAGE_STEP_NAME,
                status: "completed",
                conclusion: "skipped",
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
            steps: [
              {
                name: STAGE_STEP_NAME,
                status: "completed",
                conclusion: "failure",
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
  });
  assert.equal(reconciled.reconciled, true);

  // Newer pending job (703) AND older queued job (700) do not block run 701;
  // an in_progress job (704) DOES block.
  const queuedGithub = (includeInProgress) => async (path) => {
    if (path.includes("/workflows/deploy-vercel.yml/runs")) {
      return {
        workflow_runs: [
          ...(includeInProgress
            ? [{ id: 704, run_attempt: 1, status: "in_progress" }]
            : []),
          { id: 703, run_attempt: 1, status: "queued" },
          { id: 701, run_attempt: 1, status: "in_progress" },
          { id: 700, run_attempt: 1, status: "queued" },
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
    id: 200 - i,
    run_attempt: 1,
    status: "completed",
    conclusion: i === 0 ? "success" : "skipped",
    created_at: "2026-06-01T02:00:00Z",
    updated_at: i === 0 ? "2026-06-01T03:00:00Z" : "2026-06-01T02:00:00Z",
  }));
  const page2Runs = [
    {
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
            steps: [
              {
                name: STAGE_STEP_NAME,
                status: "completed",
                conclusion: "success",
              },
              {
                name: PROMOTE_STEP_NAME,
                status: "completed",
                conclusion: "failure",
              },
            ],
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

  // 2a. A full listing below GitHub's cap is usable. At the cap it may be truncated.
  const readHistory = (count) =>
    checkPriorMutationIntent({
      appName: "fitness",
      currentRunId: 2001,
      currentRunAttempt: 1,
      eventName: "workflow_run",
      github: async (path) => {
        const pageMatch = /&page=(\d+)$/.exec(path);
        if (pageMatch) {
          const page = Number(pageMatch[1]);
          const runs = Array.from(
            { length: page === 10 ? count - 900 : 100 },
            (_, i) => {
              const idx = (page - 1) * 100 + i;
              return {
                id: 2000 - idx,
                run_attempt: 1,
                status: "completed",
                conclusion: idx === 0 ? "success" : "skipped",
                created_at: "2026-06-01T02:00:00Z",
                updated_at:
                  idx === 0 ? "2026-06-01T03:00:00Z" : "2026-06-01T02:00:00Z",
              };
            },
          );
          return { total_count: count, workflow_runs: runs };
        }
        if (path.includes("/runs/2000/attempts/1/jobs")) {
          return {
            total_count: 1,
            jobs: [
              {
                name: "Deploy fitness",
                status: "completed",
                conclusion: "success",
                started_at: "2026-06-01T02:55:00Z",
                completed_at: "2026-06-01T03:00:00Z",
              },
            ],
          };
        }
        throw new Error(`Unexpected path: ${path}`);
      },
    });
  await readHistory(999);
  await assert.rejects(readHistory(1_000), {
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
    const stateFile = join(dir, "state", "fitness.json");
    const summaryFile = join(dir, "summary", "fitness.json");
    const hPreflight = mockReleaseHarness({ app: fitnessApp, affected: true });
    await releaseVercelInCi(
      {
        app: fitnessApp,
        sha,
        projectConfig,
        recordsContract: 6,
        phase: "check",
        stateFile,
        summaryFile,
      },
      hPreflight,
    );
    await assert.rejects(
      releaseVercelInCi(
        {
          app: fitnessApp,
          sha,
          projectConfig,
          recordsContract: 6,
          phase: "stage",
          stateFile,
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
    const markerText = await readFile(
      join(dir, "state", "fitness-stage-no-mutation"),
      "utf8",
    );
    assert.match(markerText, /stage-preflight-only/);
    assert.equal(hPreflight.posts.length, 0);

    // Next run sees Confirm no stage mutation was sent = success -> passes automatically!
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
                    name: STAGE_STEP_NAME,
                    status: "completed",
                    conclusion: "failure",
                  },
                  {
                    name: STAGE_NO_MUTATION_STEP_NAME,
                    status: "completed",
                    conclusion: "success",
                  },
                  {
                    name: PROMOTE_STEP_NAME,
                    status: "completed",
                    conclusion: "skipped",
                  },
                  {
                    name: PROMOTE_NO_MUTATION_STEP_NAME,
                    status: "completed",
                    conclusion: "skipped",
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

test("an acknowledged stage with a failed state write requires reconciliation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "release-vercel-acknowledged-"));
  try {
    const stateFile = join(dir, "state", "fitness.json");
    const summaryFile = join(dir, "summary", "fitness.json");
    const config = {
      app: fitnessApp,
      sha,
      projectConfig,
      recordsContract: 6,
      stateFile,
      summaryFile,
    };
    const harness = mockReleaseHarness();
    await releaseVercelInCi({ ...config, phase: "check" }, harness);
    await assert.rejects(
      releaseVercelInCi(
        { ...config, phase: "stage" },
        {
          ...harness,
          vercel: async (path, method, body) => {
            const response = await harness.vercel(path, method, body);
            if (method === "POST" && path === "/v13/deployments") {
              await rm(stateFile);
              await mkdir(stateFile, { mode: 0o700 });
            }
            return response;
          },
        },
      ),
      { code: "INVALID_INPUT" },
    );
    assert.equal(harness.posts.length, 1);
    await assert.rejects(
      readFile(join(dir, "state", "fitness-stage-no-mutation")),
      { code: "ENOENT" },
    );
    const summary = JSON.parse(await readFile(summaryFile, "utf8"));
    assert.equal(summary.mutationUncertain, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
