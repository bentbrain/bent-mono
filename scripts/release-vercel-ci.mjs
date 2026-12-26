import { execFileSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import deployments from "../deployments.json" with { type: "json" };
import {
  appInputDirectories,
  fileAffectsApp,
  isAppAffected,
} from "./release-scope.mjs";
import {
  isProductionGitDeployment,
  PENDING_ALIAS_STATUSES,
  isTerminalDeployment,
  releaseVercel,
  vercelApi,
} from "./release-vercel.mjs";
import {
  githubApi,
  QualificationError,
  requireReleaseChecks,
  requireReleaseRange,
  validateReleaseEvent,
} from "./require-release-checks.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const REPOSITORY = "bentbrain/bent-mono";
export const DEPLOY_WORKFLOW_FILE = "deploy-vercel.yml";
export const STAGE_STEP_NAME = "Stage candidate deployment";
export const CURRENT_MAIN_STEP_NAME =
  "Check whether release commit is still current main";
export const RELEASE_STEP_NAME = "Release affected application";
export const RETRY_SAFE_STEP_NAME = "Confirm release can retry safely";
export const STAGE_NO_MUTATION_STEP_NAME = "Confirm no stage mutation was sent";
export const PROMOTE_STEP_NAME = "Promote qualified deployment";
export const PROMOTE_NO_MUTATION_STEP_NAME =
  "Confirm no promote mutation was sent";
export const QUALIFY_JOB_NAME = "Qualify main release";
const DAY_MS = 24 * 60 * 60 * 1000;
// GitHub re-runs a workflow run only within 30 days of its first attempt, and
// cancels any run (attempt) after 35 days, waiting time included. So nothing in
// a run happens later than 65 days after it was created; one day is margin.
// https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/re-running-workflows-and-jobs
// https://docs.github.com/en/actions/reference/limits
export const RUN_ACTIVITY_WINDOW_MS = 66 * DAY_MS;
const SHA = /^[a-f0-9]{40}$/;
const TEAM_ID = /^team_[A-Za-z0-9-]+$/;
const PROJECT_ID = /^prj_[A-Za-z0-9-]+$/;
const CHECK_ID = /^chk_[A-Za-z0-9-]+$/;
const DEPLOYMENT_ID = /^dpl_[A-Za-z0-9-]+$/;
const POSITIVE_INT = /^[1-9]\d*$/;
const RECONCILED_ATTEMPT = /^[1-9]\d*-[1-9]\d*$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const isMatch = (pattern, value) =>
  typeof value === "string" && pattern.test(value);
export const HISTORY_LIMIT_TOKEN = "history-limit";
const QUEUED_JOB_STATUSES = new Set(["queued", "waiting", "pending"]);
const ALLOWED_SUMMARY_PHASES = new Set([
  "scope-checked",
  "stage-intent",
  "stage-accepted",
  "staged-ready",
  "qualified",
  "promote-intent",
  "promote-accepted",
  "promoted",
]);
const ALLOWED_SUMMARY_STATUSES = new Set([
  "in-progress",
  "skipped",
  "promoted",
  "failed",
]);
const VERCEL_HOST =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.vercel\.app$/;
const DOMAIN_HOST =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const REDIRECT_STATUSES = new Set([301, 302, 307, 308]);

export const ERROR_CODES = new Set([
  "INVALID_CONFIG",
  "INVALID_INPUT",
  "PRIOR_MUTATION_UNRESOLVED",
  "PRODUCTION_ROLLED_BACK",
  "REVIEW_CHECK_FAILED",
  "STAY_UNSUPPORTED",
  "STAGE_FAILED",
  "STAGED_BUILD_FAILED",
  "STAGED_BUILD_TIMEOUT",
  "INSPECT_FAILED",
  "AUTH_PROTECTION_BLOCKED",
  "SMOKE_CHECK_FAILED",
  "PROMOTE_FAILED",
  "LIVE_VERIFICATION_FAILED",
  "INTERNAL_ERROR",
]);

export class ReleaseCiError extends Error {
  constructor(code, message) {
    const safeCode = ERROR_CODES.has(code) ? code : "INTERNAL_ERROR";
    super(message);
    this.name = "ReleaseCiError";
    this.code = safeCode;
  }
}

const fail = (code, message) => {
  throw new ReleaseCiError(code, message);
};

const delay = (ms) =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

export function resolveProjectConfig(appName, env = process.env) {
  const teamId = env.VERCEL_ORG_ID;
  if (!isMatch(TEAM_ID, teamId))
    fail("INVALID_CONFIG", "Scoped VERCEL_ORG_ID is required.");

  if (env.VERCEL_PROJECTS_JSON) {
    let projects;
    try {
      projects = JSON.parse(env.VERCEL_PROJECTS_JSON);
    } catch {
      fail("INVALID_CONFIG", "Malformed VERCEL_PROJECTS_JSON.");
    }
    const entry =
      projects && typeof projects === "object" && !Array.isArray(projects)
        ? projects[appName]
        : null;
    if (
      !entry ||
      typeof entry !== "object" ||
      !isMatch(PROJECT_ID, entry.projectId) ||
      !isMatch(CHECK_ID, entry.requiredCheckId)
    ) {
      fail(
        "INVALID_CONFIG",
        `Missing or invalid Vercel project configuration for ${appName}.`,
      );
    }
    return {
      teamId,
      projectId: entry.projectId,
      requiredCheckId: entry.requiredCheckId,
    };
  }

  const projectId = env.VERCEL_PROJECT_ID;
  const requiredCheckId = env.VERCEL_REQUIRED_CHECK_ID;
  if (!isMatch(PROJECT_ID, projectId) || !isMatch(CHECK_ID, requiredCheckId)) {
    fail(
      "INVALID_CONFIG",
      `Missing Vercel project or check ID for ${appName}.`,
    );
  }
  return { teamId, projectId, requiredCheckId };
}

export function automationBypassSecret(project) {
  const bypass = project?.protectionBypass;
  if (!bypass || typeof bypass !== "object") return null;
  for (const [secret, entry] of Object.entries(bypass)) {
    if (
      entry?.scope === "automation-bypass" &&
      typeof secret === "string" &&
      secret.length >= 16
    ) {
      return secret;
    }
  }
  return null;
}

export async function readProductionAliases(app, { vercel = vercelApi } = {}) {
  const domains = Array.isArray(app.domains) ? app.domains : [];
  if (domains.length === 0) {
    fail("INVALID_CONFIG", `No production domains configured for ${app.name}.`);
  }
  const aliases = [];
  for (const domain of domains) {
    if (!isMatch(DOMAIN_HOST, domain)) {
      fail(
        "INVALID_CONFIG",
        `Invalid production domain configured for ${app.name}.`,
      );
    }
    try {
      const record = await vercel(`/v4/aliases/${encodeURIComponent(domain)}`);
      aliases.push({
        domain,
        deploymentId: record?.deploymentId ?? null,
        projectId: record?.projectId ?? null,
        redirect: record?.redirect ?? null,
      });
    } catch {
      aliases.push({
        domain,
        deploymentId: null,
        projectId: null,
        redirect: null,
      });
    }
  }
  return aliases;
}

export async function waitForDeploymentReady(
  deploymentId,
  {
    vercel = vercelApi,
    pollIntervalMs = 5_000,
    timeoutMs = 15 * 60_000,
    sleep = delay,
    now = Date.now,
  } = {},
) {
  if (!isMatch(DEPLOYMENT_ID, deploymentId))
    fail("INVALID_INPUT", "Invalid staged deployment ID.");
  const deadline = now() + timeoutMs;
  while (true) {
    const deployment = await vercel(
      `/v13/deployments/${deploymentId}?withGitRepoInfo=true`,
    );
    if (deployment?.readyState === "READY") return deployment;
    if (["ERROR", "CANCELED"].includes(deployment?.readyState)) {
      fail(
        "STAGED_BUILD_FAILED",
        `Staged deployment ${deploymentId} did not become READY (${deployment.readyState}).`,
      );
    }
    if (now() >= deadline) {
      fail(
        "STAGED_BUILD_TIMEOUT",
        `Timed out waiting for staged deployment ${deploymentId} to become READY.`,
      );
    }
    await sleep(pollIntervalMs);
  }
}

export async function qualifyStagedDeployment({
  app,
  deployment,
  project,
  fetchImpl = fetch,
  retries = 3,
  retryDelayMs = 2_000,
  sleep = delay,
}) {
  if (app.name === "stay") {
    fail(
      "STAY_UNSUPPORTED",
      "Stay requires authenticated host and guest runtime qualification and cannot be promoted by unauthenticated CI smoke checks.",
    );
  }
  const host = deployment?.url;
  if (!isMatch(VERCEL_HOST, host)) {
    fail(
      "SMOKE_CHECK_FAILED",
      "Staged deployment returned an unexpected host.",
    );
  }
  const bypassSecret = automationBypassSecret(project);
  const headers = {
    Accept: "text/html,application/json",
    ...(bypassSecret ? { "x-vercel-protection-bypass": bypassSecret } : {}),
  };

  const rootUrl = new URL("/", `https://${host}`);
  let rootOk = false;
  let lastSmokeStatus = 0;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const response = await fetchImpl(rootUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    lastSmokeStatus = Number.isInteger(response.status) ? response.status : 0;
    const contentType = response.headers.get("content-type") ?? "";
    const location = response.headers.get("location") ?? "";
    const body = await response.text();
    if (
      (response.status === 302 && location.includes("vercel.com/sso-api")) ||
      (response.status === 401 &&
        body.includes("Protected by Vercel Authentication"))
    ) {
      fail(
        "AUTH_PROTECTION_BLOCKED",
        `Staged deployment for ${app.name} is protected by Vercel Authentication; enable automation protection bypass on the Vercel project.`,
      );
    }
    if (
      response.status === 200 &&
      contentType.toLowerCase().includes("text/html") &&
      /(?:<!doctype\s+html|<html[\s>])/i.test(body)
    ) {
      rootOk = true;
      break;
    }
    if (attempt < retries) await sleep(retryDelayMs);
  }
  if (!rootOk) {
    fail(
      "SMOKE_CHECK_FAILED",
      `Staged smoke check for ${app.name} failed with HTTP ${lastSmokeStatus}.`,
    );
  }

  if (!app.healthPath) return { applicationSmoke: true };
  await requireHealthyDeployment({
    app,
    url: new URL(app.healthPath, `https://${host}`),
    headers,
    fetchImpl,
    retries,
    retryDelayMs,
    sleep,
  });
  return { applicationSmoke: true, applicationHealth: true };
}

// The staged build runs against the production database, so its health endpoint
// reports whether that database is ready for this version.
async function requireHealthyDeployment({
  app,
  url,
  headers,
  fetchImpl,
  retries,
  retryDelayMs,
  sleep,
}) {
  let lastStatus = 0;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const response = await fetchImpl(url, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    lastStatus = Number.isInteger(response.status) ? response.status : 0;
    const health = await response.json().catch(() => null);
    if (response.status === 200 && health?.status === "ok") return;
    if (attempt < retries) await sleep(retryDelayMs);
  }
  fail(
    "SMOKE_CHECK_FAILED",
    `Staged health check for ${app.name} failed with HTTP ${lastStatus}.`,
  );
}

function redirectMatchesTarget(location, expectedHost, requestUrl) {
  if (!location || !isMatch(DOMAIN_HOST, expectedHost)) return false;
  try {
    const resolved = new URL(location, requestUrl);
    return (
      resolved.protocol === "https:" &&
      resolved.hostname === expectedHost &&
      resolved.port === ""
    );
  } catch {
    return false;
  }
}

export async function verifyLiveProduction({
  app,
  projectId,
  deploymentId,
  vercel = vercelApi,
  fetchImpl = fetch,
  pollIntervalMs = 3_000,
  timeoutMs = 60_000,
  sleep = delay,
  now = Date.now,
}) {
  const deadline = now() + timeoutMs;
  let verifiedAliases = [];
  while (true) {
    const project = await vercel(`/v9/projects/${projectId}?rollbackInfo=true`);
    if (project?.autoAssignCustomDomains !== false) {
      fail(
        "LIVE_VERIFICATION_FAILED",
        "Vercel automatic custom domain assignment changed during release.",
      );
    }
    const aliasSettled =
      !project?.lastAliasRequest ||
      project.lastAliasRequest.jobStatus === "succeeded";
    const aliases = await readProductionAliases(app, { vercel });
    const allBound =
      aliasSettled &&
      project?.targets?.production?.id === deploymentId &&
      aliases.every(
        (alias) =>
          alias.deploymentId === deploymentId && alias.projectId === projectId,
      );
    if (allBound) {
      verifiedAliases = aliases;
      break;
    }
    if (now() >= deadline) {
      fail(
        "LIVE_VERIFICATION_FAILED",
        `Vercel production target or aliases did not converge to ${deploymentId}.`,
      );
    }
    await sleep(pollIntervalMs);
  }

  for (const alias of verifiedAliases) {
    const liveUrl = new URL("/", `https://${alias.domain}`);
    while (true) {
      let ok = false;
      try {
        const response = await fetchImpl(liveUrl, {
          method: "GET",
          redirect: "manual",
          signal: AbortSignal.timeout(15_000),
        });
        if (alias.redirect) {
          ok =
            REDIRECT_STATUSES.has(response.status) &&
            redirectMatchesTarget(
              response.headers.get("location"),
              alias.redirect,
              liveUrl,
            );
        } else {
          ok = response.status === 200;
        }
      } catch {
        // Retry until propagation deadline.
      }
      if (ok) break;
      if (now() >= deadline) {
        fail(
          "LIVE_VERIFICATION_FAILED",
          `Live verification at https://${alias.domain}/ did not confirm deployment ${deploymentId}.`,
        );
      }
      await sleep(pollIntervalMs);
    }
  }
  return {
    domains: verifiedAliases.map((alias) => ({
      domain: alias.domain,
      redirect: alias.redirect,
    })),
    deploymentId,
  };
}

async function resolveServedSha({
  app,
  projectId,
  liveProductionId,
  liveProductionSha,
  vercel,
}) {
  if (!liveProductionId) {
    return {
      servedSha: null,
      aliasesAligned: false,
      primaryAliasDeploymentId: null,
    };
  }
  const aliases = await readProductionAliases(app, { vercel });
  const aliasesAligned = aliases.every(
    (alias) =>
      alias.deploymentId === liveProductionId && alias.projectId === projectId,
  );
  if (aliasesAligned) {
    return {
      servedSha: liveProductionSha,
      aliasesAligned: true,
      primaryAliasDeploymentId: liveProductionId,
    };
  }
  const primaryAliasId = aliases[0]?.deploymentId ?? null;
  if (!isMatch(DEPLOYMENT_ID, primaryAliasId)) {
    return {
      servedSha: null,
      aliasesAligned: false,
      primaryAliasDeploymentId: null,
    };
  }
  try {
    const served = await vercel(
      `/v13/deployments/${primaryAliasId}?withGitRepoInfo=true`,
    );
    return {
      servedSha: served?.meta?.githubCommitSha ?? null,
      aliasesAligned: false,
      primaryAliasDeploymentId: primaryAliasId,
    };
  } catch {
    return {
      servedSha: null,
      aliasesAligned: false,
      primaryAliasDeploymentId: primaryAliasId,
    };
  }
}

const ALLOWED_STATUSES = new Set(["promoted", "skipped"]);
const ALLOWED_REASONS = new Set([
  "already deployed at head",
  "application inputs unchanged",
]);

export function formatPublicResult(result) {
  const safeSha = (value) => (isMatch(SHA, value) ? value : null);
  const safeDpl = (value) => (isMatch(DEPLOYMENT_ID, value) ? value : null);
  const safeLive = result?.live
    ? {
        deploymentId: safeDpl(result.live.deploymentId),
        domains: Array.isArray(result.live.domains)
          ? result.live.domains
              .filter((item) => isMatch(DOMAIN_HOST, item?.domain))
              .map((item) => ({
                domain: item.domain,
                redirect: isMatch(DOMAIN_HOST, item?.redirect)
                  ? item.redirect
                  : null,
              }))
          : [],
      }
    : undefined;

  const status = ALLOWED_STATUSES.has(result?.status)
    ? result.status
    : "skipped";
  return {
    app: typeof result?.app === "string" ? result.app : "",
    sha: safeSha(result?.sha),
    status,
    ...(status === "skipped"
      ? {
          liveProductionId: safeDpl(result.liveProductionId),
          liveProductionSha: safeSha(result.liveProductionSha),
          reason: ALLOWED_REASONS.has(result.reason)
            ? result.reason
            : "application inputs unchanged",
        }
      : {
          previousProductionId: safeDpl(result?.previousProductionId),
          previousProductionSha: safeSha(result?.previousProductionSha),
          ...(safeDpl(result?.deploymentId)
            ? { deploymentId: safeDpl(result.deploymentId) }
            : {}),
        }),
    ...(safeLive ? { live: safeLive } : {}),
  };
}

function parsePositiveInt(value) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && POSITIVE_INT.test(value)) {
    return Number(value);
  }
  return null;
}

function parseIsoMs(value) {
  if (typeof value !== "string" || !value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseJobActivityMs(job) {
  const completed = parseIsoMs(job?.completed_at);
  const started = parseIsoMs(job?.started_at);
  if (completed !== null && started !== null) {
    return Math.max(completed, started);
  }
  return completed ?? started;
}

function parseReconciledRuns(reconciledRun, eventName, allowLocal = false) {
  if (
    reconciledRun === undefined ||
    reconciledRun === null ||
    reconciledRun === ""
  ) {
    return null;
  }
  if (typeof reconciledRun !== "string") {
    fail("INVALID_INPUT", "Malformed reconciled_run value.");
  }
  if (eventName !== "workflow_dispatch") {
    fail(
      "INVALID_INPUT",
      "Reconciliation requires a manual workflow_dispatch run.",
    );
  }
  const tokens = reconciledRun.split(",").map((token) => token.trim());
  if (tokens.length === 0) {
    fail("INVALID_INPUT", "Malformed reconciled_run value.");
  }
  const parsed = new Set();
  for (const token of tokens) {
    const valid =
      isMatch(RECONCILED_ATTEMPT, token) ||
      token === HISTORY_LIMIT_TOKEN ||
      (allowLocal && token === "local");
    if (!valid || parsed.has(token)) {
      fail("INVALID_INPUT", "Malformed reconciled_run value.");
    }
    parsed.add(token);
  }
  return parsed;
}

function stepConfirmedNoMutation(job, stepName) {
  const matches = job.steps.filter((step) => step?.name === stepName);
  return (
    matches.length === 1 &&
    matches[0].status === "completed" &&
    matches[0].conclusion === "success"
  );
}

function releaseStep(job) {
  if (!Array.isArray(job?.steps)) return null;
  const matches = job.steps.filter((step) => step?.name === RELEASE_STEP_NAME);
  return matches.length === 1 ? matches[0] : null;
}

// Only a job whose release step ran to completion checked live production, so
// only that job settles earlier attempts. A superseded job skips the step.
function releaseStepSucceeded(job) {
  const step = releaseStep(job);
  return step?.status === "completed" && step.conclusion === "success";
}

function isNonMutatingJobFailure(job) {
  if (!Array.isArray(job?.steps) || job.steps.length === 0) return false;
  const releaseSteps = job.steps.filter(
    (step) => step?.name === RELEASE_STEP_NAME,
  );
  if (releaseSteps.length > 0) {
    if (releaseSteps.length !== 1 || releaseSteps[0].status !== "completed")
      return false;
    const { conclusion } = releaseSteps[0];
    return (
      conclusion === "skipped" ||
      (conclusion === "failure" &&
        stepConfirmedNoMutation(job, RETRY_SAFE_STEP_NAME))
    );
  }
  const stageSteps = job.steps.filter((step) => step?.name === STAGE_STEP_NAME);
  const promoteSteps = job.steps.filter(
    (step) => step?.name === PROMOTE_STEP_NAME,
  );
  if (stageSteps.length !== 1 || promoteSteps.length !== 1) return false;
  const [stageStep] = stageSteps;
  const [promoteStep] = promoteSteps;
  if (stageStep.status !== "completed" || promoteStep.status !== "completed") {
    return false;
  }
  const stageSafe =
    stageStep.conclusion === "skipped" ||
    stageStep.conclusion === "success" ||
    (stageStep.conclusion === "failure" &&
      stepConfirmedNoMutation(job, STAGE_NO_MUTATION_STEP_NAME));
  const promoteSafe =
    promoteStep.conclusion === "skipped" ||
    (promoteStep.conclusion === "failure" &&
      stepConfirmedNoMutation(job, PROMOTE_NO_MUTATION_STEP_NAME));
  return stageSafe && promoteSafe;
}

function normalizeWorkflowRuns(workflowRuns, runId) {
  const normalizedRuns = [];
  for (const run of workflowRuns) {
    const itemId = parsePositiveInt(run?.id);
    const itemAttempt = parsePositiveInt(run?.run_attempt);
    if (!itemId || !itemAttempt) {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        "Malformed run metadata in Deploy Vercel workflow history.",
      );
    }
    if (runId !== null && itemId === runId) continue;
    // The listing is unfiltered. Only canonical main runs can reach the
    // vercel-production environment, so only they count, either way.
    if (
      run.head_branch !== "main" ||
      run.path !== `.github/workflows/${DEPLOY_WORKFLOW_FILE}` ||
      run.repository?.full_name !== REPOSITORY ||
      run.head_repository?.full_name !== REPOSITORY
    ) {
      continue;
    }
    // A single-attempt workflow run that is skipped or still unstarted
    // (queued/waiting/pending) never executed any job and cannot have mutated Vercel.
    if (
      itemAttempt === 1 &&
      ((run.status === "completed" && run.conclusion === "skipped") ||
        QUEUED_JOB_STATUSES.has(run.status))
    ) {
      continue;
    }
    normalizedRuns.push({
      id: itemId,
      runAttempt: itemAttempt,
      status: run.status,
      // Only trust updated_at for execution-activity ordering; never fall back
      // to created_at, because a rerun of an older run executes after created_at.
      updatedMs: parseIsoMs(run.updated_at),
    });
  }
  // Sort by latest execution activity (updated_at) descending so reruns of
  // older workflow run IDs are inspected before earlier successes. Runs with
  // missing/invalid updated_at sort first so they are never skipped behind a cutoff.
  normalizedRuns.sort((a, b) => {
    const aTime = a.updatedMs ?? Number.POSITIVE_INFINITY;
    const bTime = b.updatedMs ?? Number.POSITIVE_INFINITY;
    if (bTime !== aTime) return bTime - aTime;
    return b.id - a.id;
  });
  return normalizedRuns;
}

// Inspects attempts newest activity first until the newest release of the app.
// Job lookups are cached across calls, so reading another page of history
// costs only the attempts it adds.
async function inspectAttempts({
  workflowRuns,
  runId,
  runAttempt,
  appName,
  lookupJobs,
  horizonMs = Number.NEGATIVE_INFINITY,
}) {
  const normalizedRuns = normalizeWorkflowRuns(workflowRuns, runId);
  const attemptsToCheck = [];
  if (runId !== null && runAttempt > 1) {
    for (let attempt = runAttempt - 1; attempt >= 1; attempt--) {
      attemptsToCheck.push({
        id: runId,
        attempt,
        status: "completed",
        runUpdatedMs: null,
      });
    }
  }
  for (const run of normalizedRuns) {
    for (let attempt = run.runAttempt; attempt >= 1; attempt--) {
      const attemptStatus =
        attempt === run.runAttempt ? run.status : "completed";
      // Skip an unstarted latest attempt without spending a job lookup, while
      // still inspecting earlier completed attempts of the same run.
      if (
        attempt === run.runAttempt &&
        QUEUED_JOB_STATUSES.has(attemptStatus)
      ) {
        continue;
      }
      attemptsToCheck.push({
        id: run.id,
        attempt,
        status: attemptStatus,
        runUpdatedMs: run.updatedMs,
      });
    }
  }

  const targetJobName = `Deploy ${appName}`;
  let latestSuccessMs = null;
  let budgetExceeded = false;
  const unresolvedRecords = [];
  const succeededRuns = new Set();

  for (const entry of attemptsToCheck) {
    if (
      latestSuccessMs !== null &&
      entry.runUpdatedMs !== null &&
      entry.runUpdatedMs < latestSuccessMs
    ) {
      break;
    }
    // A run not read yet may have activity up to the horizon, so attempts at
    // or before it wait until the history is read further.
    if (entry.runUpdatedMs !== null && entry.runUpdatedMs <= horizonMs) {
      break;
    }
    // Earlier attempts of the same run always preceded a later successful attempt
    // of that same run.
    if (succeededRuns.has(entry.id)) {
      continue;
    }
    const jobs = await lookupJobs(entry);
    if (jobs === null) {
      budgetExceeded = true;
      break;
    }
    const appJob = jobs.find((job) => job?.name === targetJobName);
    if (!appJob) {
      // With complete job listing (total_count <= jobs.length), absence of
      // Deploy <app> means this attempt never started a job for <app>.
      continue;
    }
    if (QUEUED_JOB_STATUSES.has(appJob.status)) {
      // Queued/waiting/pending jobs have not started executing any steps and
      // wait behind the concurrency group lock regardless of run ID order.
      continue;
    }
    if (appJob.status !== "completed") {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        `Deploy Vercel attempt ${entry.id}-${entry.attempt} for ${appName} is still in progress.`,
      );
    }
    if (appJob.conclusion === "success") {
      // A job that skipped its release step (a superseded commit) neither
      // mutated Vercel nor confirmed live production.
      if (!releaseStepSucceeded(appJob)) continue;
      succeededRuns.add(entry.id);
      const doneMs = parseJobActivityMs(appJob);
      if (doneMs !== null) {
        latestSuccessMs =
          latestSuccessMs === null ? doneMs : Math.max(latestSuccessMs, doneMs);
      }
      continue;
    }
    if (
      appJob.conclusion === "skipped" &&
      (!Array.isArray(appJob.steps) ||
        appJob.steps.every((step) => step?.conclusion === "skipped"))
    ) {
      continue;
    }
    if (isNonMutatingJobFailure(appJob)) {
      continue;
    }
    unresolvedRecords.push({
      key: `${entry.id}-${entry.attempt}`,
      timeMs: parseJobActivityMs(appJob),
    });
  }
  return { latestSuccessMs, unresolvedRecords, budgetExceeded };
}

export async function checkPriorMutationIntent({
  appName,
  summaryFile,
  currentRunId = null,
  currentRunAttempt = 1,
  eventName = "",
  reconciledRun = "",
  github = githubApi,
  maxJobLookups = 100,
  maxRunPages = 30,
}) {
  const runId = parsePositiveInt(currentRunId);
  const runAttempt = parsePositiveInt(currentRunAttempt) ?? 1;
  const reconciledSet = parseReconciledRuns(
    reconciledRun,
    eventName,
    runId === null,
  );
  const unresolved = [];

  if (summaryFile) {
    const target = resolve(summaryFile);
    let existingRaw = null;
    try {
      existingRaw = await readFile(target, "utf8");
    } catch (error) {
      if (error?.code !== "ENOENT") {
        fail(
          "PRIOR_MUTATION_UNRESOLVED",
          "Could not read prior release summary; inspect Vercel before reconciling.",
        );
      }
    }
    if (existingRaw !== null) {
      let parsed;
      try {
        parsed = JSON.parse(existingRaw);
      } catch {
        fail(
          "PRIOR_MUTATION_UNRESOLVED",
          "Prior release summary is unreadable; inspect Vercel before reconciling.",
        );
      }
      if (parsed?.mutationUncertain === true) {
        const key =
          parsePositiveInt(parsed.runId) && parsePositiveInt(parsed.runAttempt)
            ? `${parsed.runId}-${parsed.runAttempt}`
            : "local";
        unresolved.push(key);
      }
    }
  }

  const jobCache = new Map();
  let lookups = 0;
  const lookupJobs = async (entry) => {
    const key = `${entry.id}-${entry.attempt}`;
    if (jobCache.has(key)) return jobCache.get(key);
    if (lookups >= maxJobLookups) return null;
    lookups++;
    let jobsReply;
    try {
      jobsReply = await github(
        `/repos/${REPOSITORY}/actions/runs/${entry.id}/attempts/${entry.attempt}/jobs?per_page=100`,
      );
    } catch {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        `Failed to inspect Deploy Vercel attempt ${key}.`,
      );
    }
    const jobs = jobsReply?.jobs;
    if (
      !Array.isArray(jobs) ||
      (Number.isSafeInteger(jobsReply?.total_count) &&
        jobsReply.total_count > jobs.length)
    ) {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        `Incomplete job history for Deploy Vercel attempt ${key}.`,
      );
    }
    jobCache.set(key, jobs);
    return jobs;
  };
  const inspect = (workflowRuns, horizonMs) =>
    inspectAttempts({
      workflowRuns,
      runId,
      runAttempt,
      appName,
      lookupJobs,
      horizonMs,
    });

  // GitHub lists runs newest first by creation time. Reading stops once the
  // unread runs are too old to have any activity after the newest release of
  // the app, so the history read stays bounded as the workflow ages. The list
  // is not filtered by branch, because GitHub caps filtered lists at 1,000 runs;
  // runs from other refs skip every job and are passed over below.
  const workflowRuns = [];
  const seenRunIds = new Set();
  let historyCovered = false;
  let expectedTotal;
  let oldestCreatedMs = Number.POSITIVE_INFINITY;
  let creationOrderKnown = true;
  let inspection;
  for (let page = 1; page <= maxRunPages; page++) {
    let runsReply;
    try {
      runsReply = await github(
        `/repos/${REPOSITORY}/actions/workflows/${DEPLOY_WORKFLOW_FILE}/runs?per_page=100&page=${page}`,
      );
    } catch {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        "Failed to verify prior Deploy Vercel workflow history.",
      );
    }
    const pageRuns = runsReply?.workflow_runs;
    const totalCount = runsReply?.total_count;
    const hasTotalCount = Number.isSafeInteger(totalCount) && totalCount >= 0;
    if (
      !Array.isArray(pageRuns) ||
      pageRuns.length > 100 ||
      (totalCount !== undefined && !hasTotalCount)
    ) {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        "Malformed Deploy Vercel workflow history response.",
      );
    }
    if (page === 1) expectedTotal = totalCount;
    else if (totalCount !== expectedTotal) {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        "Deploy Vercel workflow history changed while reading its pages.",
      );
    }
    for (const run of pageRuns) {
      const itemId = parsePositiveInt(run?.id);
      if (!itemId) {
        fail(
          "PRIOR_MUTATION_UNRESOLVED",
          "Malformed run metadata in Deploy Vercel workflow history.",
        );
      }
      if (seenRunIds.has(itemId)) {
        fail(
          "PRIOR_MUTATION_UNRESOLVED",
          "Deploy Vercel workflow history changed while reading its pages.",
        );
      }
      seenRunIds.add(itemId);
      workflowRuns.push(run);
      const createdMs = parseIsoMs(run?.created_at);
      if (createdMs === null || createdMs > oldestCreatedMs) {
        creationOrderKnown = false;
      } else {
        oldestCreatedMs = createdMs;
      }
    }
    if (
      pageRuns.length < 100 ||
      (hasTotalCount && workflowRuns.length >= totalCount)
    ) {
      historyCovered = !hasTotalCount || workflowRuns.length === totalCount;
      break;
    }
    // Runs on later pages were created earlier, so their activity ends by
    // the oldest creation time read plus the activity window. Only attempts
    // after that are inspected in order now.
    inspection = await inspect(
      workflowRuns,
      creationOrderKnown
        ? oldestCreatedMs + RUN_ACTIVITY_WINDOW_MS
        : Number.POSITIVE_INFINITY,
    );
    if (inspection.budgetExceeded) break;
    if (
      creationOrderKnown &&
      inspection.latestSuccessMs !== null &&
      oldestCreatedMs + RUN_ACTIVITY_WINDOW_MS < inspection.latestSuccessMs
    ) {
      historyCovered = true;
      break;
    }
  }
  if (!inspection?.budgetExceeded) inspection = await inspect(workflowRuns);

  const { latestSuccessMs, unresolvedRecords, budgetExceeded } = inspection;

  for (const record of unresolvedRecords) {
    if (
      latestSuccessMs === null ||
      record.timeMs === null ||
      record.timeMs >= latestSuccessMs
    ) {
      if (!unresolved.includes(record.key)) {
        unresolved.push(record.key);
      }
    }
  }

  // A rerun can wait in the queue after it was requested, so a recent success
  // cannot rule out newer activity on a run that was not read.
  if (budgetExceeded || !historyCovered) {
    if (!unresolved.includes(HISTORY_LIMIT_TOKEN)) {
      unresolved.push(HISTORY_LIMIT_TOKEN);
    }
  }

  if (unresolved.length > 0) {
    const matched =
      reconciledSet !== null &&
      reconciledSet.size === unresolved.length &&
      unresolved.every((key) => reconciledSet.has(key));
    if (!matched) {
      fail(
        "PRIOR_MUTATION_UNRESOLVED",
        `Prior Deploy Vercel attempt(s) ${unresolved.join(",")} for ${appName} have unresolved mutation intent; inspect Vercel and dispatch with reconciled_run=${unresolved.join(",")} after verifying live state.`,
      );
    }
  }

  return { unresolved, reconciled: unresolved.length > 0 };
}

async function writeSanitizedSummary(summaryFile, fields) {
  if (!summaryFile) return;
  const target = resolve(summaryFile);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const safeApp = isMatch(/^[a-z0-9-]+$/, fields.app) ? fields.app : "";
  const safeSha = isMatch(SHA, fields.sha) ? fields.sha : null;
  const safePhase = ALLOWED_SUMMARY_PHASES.has(fields.phase)
    ? fields.phase
    : "scope-checked";
  const safeStatus = ALLOWED_SUMMARY_STATUSES.has(fields.status)
    ? fields.status
    : "failed";
  const safePreviousId = isMatch(DEPLOYMENT_ID, fields.previousProductionId)
    ? fields.previousProductionId
    : null;
  const safeStagedId = isMatch(DEPLOYMENT_ID, fields.stagedDeploymentId)
    ? fields.stagedDeploymentId
    : null;
  const safeErrorCode =
    typeof fields.errorCode === "string" && ERROR_CODES.has(fields.errorCode)
      ? fields.errorCode
      : undefined;
  const safeRunId = parsePositiveInt(fields.runId);
  const safeRunAttempt = parsePositiveInt(fields.runAttempt);
  const safeAt =
    isMatch(ISO_TIMESTAMP, fields.at) && parseIsoMs(fields.at) !== null
      ? fields.at
      : new Date().toISOString();
  const sanitized = {
    app: safeApp,
    sha: safeSha,
    phase: safePhase,
    status: safeStatus,
    mutationUncertain: Boolean(fields.mutationUncertain),
    previousProductionId: safePreviousId,
    stagedDeploymentId: safeStagedId,
    ...(safeRunId ? { runId: safeRunId, runAttempt: safeRunAttempt ?? 1 } : {}),
    at: safeAt,
    ...(safeErrorCode ? { errorCode: safeErrorCode } : {}),
  };
  await writeFile(target, JSON.stringify(sanitized, null, 2) + "\n", {
    mode: 0o600,
  });
}

function classifyError(error, phase) {
  if (error instanceof ReleaseCiError) return error;
  if (phase === "stage-intent") {
    return new ReleaseCiError("STAGE_FAILED", "Vercel stage failed.");
  }
  if (phase === "staged-ready") {
    return new ReleaseCiError("INSPECT_FAILED", "Vercel inspect failed.");
  }
  if (phase === "promote-intent") {
    return new ReleaseCiError("PROMOTE_FAILED", "Vercel promote failed.");
  }
  return new ReleaseCiError("INTERNAL_ERROR", "Release failed unexpectedly.");
}

async function waitForProjectAliasSettled(
  projectId,
  {
    vercel = vercelApi,
    pollIntervalMs = 3_000,
    timeoutMs = 60_000,
    sleep = delay,
    now = Date.now,
  } = {},
) {
  const deadline = now() + timeoutMs;
  while (true) {
    let project;
    try {
      project = await vercel(`/v9/projects/${projectId}?rollbackInfo=true`);
    } catch {
      fail("STAGE_FAILED", "Failed to read Vercel project metadata.");
    }
    const aliasStatus = project?.lastAliasRequest?.jobStatus;
    if (!project?.lastAliasRequest || aliasStatus === "succeeded") {
      return project;
    }
    if (!PENDING_ALIAS_STATUSES.has(aliasStatus)) {
      fail(
        "STAGE_FAILED",
        "Vercel project has a failed or unknown alias assignment.",
      );
    }
    if (now() >= deadline) {
      fail(
        "STAGE_FAILED",
        "Timed out waiting for pending Vercel alias assignment to settle.",
      );
    }
    await sleep(pollIntervalMs);
  }
}

async function isJournalAbsent(journalPath) {
  try {
    await lstat(journalPath);
    return false;
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

function buildReleaseConfig(
  projectConfig,
  previousProductionId,
  expectedPriorFirstReleaseIds,
) {
  if (
    previousProductionId !== null &&
    !isMatch(DEPLOYMENT_ID, previousProductionId)
  ) {
    fail("INVALID_CONFIG", "Malformed live Vercel production deployment ID.");
  }
  const hasPriorIds =
    previousProductionId === null &&
    Array.isArray(expectedPriorFirstReleaseIds) &&
    expectedPriorFirstReleaseIds.length > 0 &&
    expectedPriorFirstReleaseIds.every((entry) =>
      isMatch(DEPLOYMENT_ID, entry),
    );
  return {
    teamId: projectConfig.teamId,
    projectId: projectConfig.projectId,
    expectedProductionId: previousProductionId,
    requiredCheckId: projectConfig.requiredCheckId,
    ...(previousProductionId === null ? { firstRelease: true } : {}),
    ...(hasPriorIds ? { expectedPriorFirstReleaseIds } : {}),
  };
}

function validateReleaseBasics(app, sha) {
  if (!isMatch(SHA, sha))
    fail("INVALID_INPUT", "Release source must be a full commit SHA.");
  if (app.name === "stay") {
    fail(
      "STAY_UNSUPPORTED",
      "Stay requires authenticated host and guest runtime qualification and cannot be promoted by unauthenticated CI smoke checks.",
    );
  }
}

async function inspectFirstReleaseInventory({
  sha,
  project,
  projectConfig,
  vercel,
}) {
  const empty = {
    resumableCandidateId: null,
    expectedPriorFirstReleaseIds: [],
  };
  let inventory;
  try {
    inventory = await vercel(
      `/v6/deployments?projectId=${projectConfig.projectId}&target=production&limit=100`,
    );
  } catch {
    return empty;
  }
  const deployments = Array.isArray(inventory?.deployments)
    ? inventory.deployments
    : null;
  if (!deployments || inventory?.pagination?.next || deployments.length === 0) {
    return empty;
  }

  const isTerminal = (entry) =>
    isTerminalDeployment(entry.state, entry.deployment.readyState);

  const verified = [];
  for (const item of deployments) {
    const candidateId = item?.uid ?? item?.id;
    if (
      !isMatch(DEPLOYMENT_ID, candidateId) ||
      (item?.uid && item?.id && item.uid !== item.id)
    ) {
      return empty;
    }
    let deployment;
    try {
      deployment = await vercel(
        `/v13/deployments/${candidateId}?withGitRepoInfo=true`,
      );
    } catch {
      return empty;
    }
    if (!isProductionGitDeployment(deployment, candidateId, project)) {
      return empty;
    }
    verified.push({
      id: candidateId,
      created: typeof item.created === "number" ? item.created : 0,
      state: item.state,
      deployment,
    });
  }

  const viable = verified
    .filter(
      (entry) =>
        entry.deployment.nodeVersion === "24.x" &&
        !["ERROR", "CANCELED"].includes(entry.state) &&
        !["ERROR", "CANCELED"].includes(entry.deployment.readyState) &&
        entry.deployment.gitSource.sha === sha,
    )
    .sort((a, b) => b.created - a.created);

  if (viable.length > 0) {
    const chosen = viable[0];
    const others = verified.filter((entry) => entry.id !== chosen.id);
    const othersSafe = others.every(
      (entry) => isTerminal(entry) && entry.created <= chosen.created,
    );
    if (othersSafe) {
      return {
        resumableCandidateId: chosen.id,
        expectedPriorFirstReleaseIds: others.map((entry) => entry.id),
      };
    }
  }

  // Allow first-release recovery staging when every prior production deployment
  // is a verified terminal main build for this project (e.g., failed ERROR/CANCELED
  // candidate, superseded SHA, or older READY superseded by a newer terminal failure).
  if (verified.every((entry) => isTerminal(entry))) {
    return {
      resumableCandidateId: null,
      expectedPriorFirstReleaseIds: verified.map((entry) => entry.id),
    };
  }
  return empty;
}

async function markRetrySafe(retryMarker) {
  if (retryMarker)
    await writeFile(retryMarker, "retry-safe\n", { mode: 0o600 });
}

async function createPrivateWorkDir(tempBase, appName) {
  await mkdir(tempBase, { recursive: true, mode: 0o700 });
  const workDir = await mkdtemp(join(tempBase, `release-vercel-${appName}-`));
  await chmod(workDir, 0o700);
  return workDir;
}

// An Instant Rollback leaves a rollback as the project's last alias request.
// Vercel also sets lastRollbackTarget on ordinary promotions, so only the
// request type tells them apart.
export function isProductionRolledBack(project) {
  const request = project?.lastAliasRequest;
  return Boolean(request) && request.type !== "promote";
}

// The commit live production was built from, when its deployment's Git
// source confirms the commit in its metadata.
async function verifiedProductionSha({ project, deploymentId, vercel }) {
  const claimedSha = project?.targets?.production?.meta?.githubCommitSha;
  let deployment = null;
  try {
    deployment = await vercel(
      `/v13/deployments/${deploymentId}?withGitRepoInfo=true`,
    );
  } catch {
    deployment = null;
  }
  if (
    !isMatch(SHA, claimedSha) ||
    !isProductionGitDeployment(deployment, deploymentId, project) ||
    deployment.gitSource.sha !== claimedSha
  )
    fail(
      "REVIEW_CHECK_FAILED",
      "The live production commit is unknown, so the pull requests this release adds cannot be checked.",
    );
  return claimedSha;
}

function checkReleaseRangeWith(github, repoRoot) {
  return async ({ app, previous, sha }) => {
    const inputDirs = appInputDirectories(app, repoRoot);
    return requireReleaseRange(
      {
        previous,
        sha,
        root: repoRoot,
        affectsApp: (file) => fileAffectsApp(file, { app, inputDirs }),
      },
      github,
    );
  };
}

const DOMAIN_PAGE_LIMIT = 20;

// Every production domain of the Vercel project, following pagination.
// Promotion moves all of them, including ones deployments.json doesn't list.
async function readProjectProductionDomains(projectId, vercel) {
  const unreadable = () =>
    fail(
      "REVIEW_CHECK_FAILED",
      "The project's production domains could not be read, so the pull requests this release adds cannot be checked.",
    );
  const names = new Set();
  const cursors = new Set();
  let until = null;
  for (let page = 0; page < DOMAIN_PAGE_LIMIT; page++) {
    const query = new URLSearchParams({ limit: "100" });
    if (until !== null) query.set("until", String(until));
    let reply;
    try {
      reply = await vercel(`/v9/projects/${projectId}/domains?${query}`);
    } catch {
      unreadable();
    }
    if (!Array.isArray(reply?.domains)) unreadable();
    for (const domain of reply.domains) {
      if (!isMatch(DOMAIN_HOST, domain?.name)) unreadable();
      if (!domain.gitBranch && !domain.customEnvironmentId)
        names.add(domain.name);
    }
    // Only an explicit null cursor ends the list.
    const next = reply.pagination?.next;
    if (next === null) return [...names].sort();
    if (!Number.isSafeInteger(next) || cursors.has(next)) unreadable();
    cursors.add(next);
    until = next;
  }
  return unreadable();
}

// The deployment each production domain of the project serves, or null for a
// domain Vercel confirms has no alias. Every domain deployments.json lists
// must be one of them. Any other failed read stops the release.
async function readServedBindings(app, projectId, vercel) {
  const configured = Array.isArray(app.domains) ? app.domains : [];
  if (
    configured.length === 0 ||
    !configured.every((d) => isMatch(DOMAIN_HOST, d))
  )
    fail(
      "INVALID_CONFIG",
      `Invalid production domains configured for ${app.name}.`,
    );
  const domains = await readProjectProductionDomains(projectId, vercel);
  if (!configured.every((domain) => domains.includes(domain)))
    fail(
      "REVIEW_CHECK_FAILED",
      `A production domain listed for ${app.name} in deployments.json is missing from its Vercel project.`,
    );
  const bindings = [];
  for (const domain of domains) {
    let deploymentId;
    try {
      const record = await vercel(`/v4/aliases/${encodeURIComponent(domain)}`);
      // Only a missing alias (HTTP 404) marks a domain unassigned.
      deploymentId = record?.deploymentId ?? "";
    } catch (error) {
      if (error?.status !== 404)
        fail(
          "REVIEW_CHECK_FAILED",
          "A production domain's deployment could not be read, so the pull requests this release adds cannot be checked.",
        );
      deploymentId = null;
    }
    if (deploymentId !== null && !isMatch(DEPLOYMENT_ID, deploymentId))
      fail(
        "REVIEW_CHECK_FAILED",
        "A production domain serves a deployment whose commit is unknown, so the pull requests this release adds cannot be checked.",
      );
    bindings.push({ domain, deploymentId });
  }
  return bindings;
}

// The commits the release replaces: live production's, plus each commit a
// production domain still serves from another deployment, since promotion
// moves every domain to the release. Each must be a verified production Git
// deployment of the project. With no live production and no served domain,
// the release is a first release and starts from null.
async function servedReleaseStarts({
  bindings,
  project,
  liveProductionId,
  liveProductionSha,
  vercel,
}) {
  const starts = new Set(liveProductionId === null ? [] : [liveProductionSha]);
  for (const { deploymentId } of bindings) {
    if (deploymentId === null || deploymentId === liveProductionId) continue;
    let deployment = null;
    try {
      deployment = await vercel(
        `/v13/deployments/${deploymentId}?withGitRepoInfo=true`,
      );
    } catch {
      deployment = null;
    }
    if (!isProductionGitDeployment(deployment, deploymentId, project))
      fail(
        "REVIEW_CHECK_FAILED",
        "A production domain serves a deployment whose commit is unknown, so the pull requests this release adds cannot be checked.",
      );
    starts.add(deployment.gitSource.sha);
  }
  return starts.size === 0 ? [null] : [...starts];
}

// Checks the pull requests between each commit the release replaces and the
// release commit. A first release (start null) checks the release commit's
// own changes.
async function checkPullRequestsInRange({ app, starts, sha, checkRange }) {
  try {
    for (const previous of starts) await checkRange({ app, previous, sha });
  } catch (error) {
    if (error instanceof ReleaseCiError) throw error;
    fail(
      "REVIEW_CHECK_FAILED",
      error instanceof QualificationError
        ? error.message
        : "The pull requests this release adds could not be checked.",
    );
  }
}

async function runCheckPhase(
  {
    app,
    sha,
    projectConfig,
    force = false,
    summaryFile,
    currentRunId = null,
    currentRunAttempt = 1,
    eventName = "",
    reconciledRun = "",
    supersedeRollback = false,
    repoRoot = root,
  },
  {
    vercel = vercelApi,
    github = githubApi,
    checkAffected = (appName, baseSha, headSha) =>
      isAppAffected(appName, baseSha, headSha, { root: repoRoot }),
    checkRange = checkReleaseRangeWith(github, repoRoot),
    fetchImpl = fetch,
    livePollIntervalMs = 3_000,
    liveTimeoutMs = 60_000,
    maxJobLookups = 100,
    sleep = delay,
    now = Date.now,
  } = {},
) {
  validateReleaseBasics(app, sha);
  if (
    supersedeRollback &&
    eventName !== "workflow_dispatch" &&
    parsePositiveInt(currentRunId) !== null
  )
    fail(
      "INVALID_INPUT",
      "Superseding a rollback requires a manual workflow_dispatch run.",
    );
  const prior = await checkPriorMutationIntent({
    appName: app.name,
    summaryFile,
    currentRunId,
    currentRunAttempt,
    eventName,
    reconciledRun,
    github,
    maxJobLookups,
  });

  let liveProductionId = null;
  try {
    const project = await waitForProjectAliasSettled(projectConfig.projectId, {
      vercel,
      pollIntervalMs: livePollIntervalMs,
      timeoutMs: liveTimeoutMs,
      sleep,
      now,
    });
    liveProductionId = project?.targets?.production?.id ?? null;

    if (
      liveProductionId !== null &&
      !isMatch(DEPLOYMENT_ID, liveProductionId)
    ) {
      fail("INVALID_CONFIG", "Malformed live Vercel production deployment ID.");
    }
    // The skip decision and the release range both start from this commit.
    const liveProductionSha =
      liveProductionId === null
        ? null
        : await verifiedProductionSha({
            project,
            deploymentId: liveProductionId,
            vercel,
          });

    // After an Instant Rollback, main still holds the change that was rolled
    // back, so no run releases this app until a dispatch supersedes the
    // rollback. That promotion ends the pause.
    const rolledBack = isProductionRolledBack(project);
    if (rolledBack && !supersedeRollback)
      fail(
        "PRODUCTION_ROLLED_BACK",
        `Production for ${app.name} was rolled back in Vercel. Releases of ${app.name} stay paused until Deploy Vercel is dispatched for ${app.name} with supersede_rollback.`,
      );

    if (!force && !rolledBack) {
      const { servedSha, aliasesAligned } = await resolveServedSha({
        app,
        projectId: projectConfig.projectId,
        liveProductionId,
        liveProductionSha,
        vercel,
      });
      // Only skip when EVERY configured production domain alias is aligned to the
      // live production deployment; divergent aliases always require reconciliation.
      if (aliasesAligned && liveProductionId) {
        const scope = checkAffected(app.name, servedSha, sha);
        if (!scope.affected) {
          let live;
          if (servedSha === sha || prior.reconciled) {
            live = await verifyLiveProduction({
              app,
              projectId: projectConfig.projectId,
              deploymentId: liveProductionId,
              vercel,
              fetchImpl,
              pollIntervalMs: livePollIntervalMs,
              timeoutMs: liveTimeoutMs,
              sleep,
              now,
            });
          }
          await writeSanitizedSummary(summaryFile, {
            app: app.name,
            sha,
            phase: "scope-checked",
            status: "skipped",
            mutationUncertain: false,
            previousProductionId: liveProductionId,
            stagedDeploymentId: null,
            runId: currentRunId,
            runAttempt: currentRunAttempt,
            at: new Date(now()).toISOString(),
          });
          return {
            shouldDeploy: false,
            result: formatPublicResult({
              app: app.name,
              sha,
              liveProductionId,
              liveProductionSha: servedSha,
              status: "skipped",
              reason: scope.reason,
              ...(live ? { live } : {}),
            }),
          };
        }
      }
    }

    // Every pull request merged since the commits production serves, or the
    // release commit's own for a first release.
    const servedBindings = await readServedBindings(
      app,
      projectConfig.projectId,
      vercel,
    );
    const rangeStarts = await servedReleaseStarts({
      bindings: servedBindings,
      project,
      liveProductionId,
      liveProductionSha,
      vercel,
    });
    await checkPullRequestsInRange({
      app,
      starts: rangeStarts,
      sha,
      checkRange,
    });

    const firstReleaseInventory =
      liveProductionId === null
        ? await inspectFirstReleaseInventory({
            sha,
            project,
            projectConfig,
            vercel,
          })
        : { resumableCandidateId: null, expectedPriorFirstReleaseIds: [] };
    const { resumableCandidateId, expectedPriorFirstReleaseIds } =
      firstReleaseInventory;

    const state = {
      app: app.name,
      sha,
      previousProductionId: liveProductionId,
      previousProductionSha: liveProductionSha,
      rangeStarts,
      servedBindings,
      // Staging and promotion refuse if production's alias history moves on.
      aliasRequest: project?.lastAliasRequest ?? null,
      ...(resumableCandidateId
        ? { stagedDeploymentId: resumableCandidateId }
        : {}),
      ...(expectedPriorFirstReleaseIds.length > 0
        ? { expectedPriorFirstReleaseIds }
        : {}),
    };
    await writeSanitizedSummary(summaryFile, {
      app: app.name,
      sha,
      phase: resumableCandidateId ? "stage-accepted" : "scope-checked",
      status: "in-progress",
      mutationUncertain: false,
      previousProductionId: liveProductionId,
      stagedDeploymentId: resumableCandidateId,
      runId: currentRunId,
      runAttempt: currentRunAttempt,
      at: new Date(now()).toISOString(),
    });
    return {
      shouldDeploy: true,
      shouldStage: !resumableCandidateId,
      state,
    };
  } catch (error) {
    const safeError = classifyError(error, "scope-checked");
    await writeSanitizedSummary(summaryFile, {
      app: app.name,
      sha,
      phase: "scope-checked",
      status: "failed",
      mutationUncertain: false,
      previousProductionId: liveProductionId,
      stagedDeploymentId: null,
      runId: currentRunId,
      runAttempt: currentRunAttempt,
      at: new Date(now()).toISOString(),
      errorCode: safeError.code,
    });
    throw safeError;
  }
}

async function runStagePhase(
  {
    app,
    sha,
    projectConfig,
    summaryFile,
    state,
    currentRunId = null,
    currentRunAttempt = 1,
    eventName = "",
    reconciledRun = "",
    tempBase = process.env.RUNNER_TEMP || tmpdir(),
    retryMarker,
  },
  {
    vercel = vercelApi,
    github = githubApi,
    qualify = (commit) => requireReleaseChecks(commit, github),
    checkout,
    maxJobLookups = 100,
    now = Date.now,
  } = {},
) {
  validateReleaseBasics(app, sha);
  await checkPriorMutationIntent({
    appName: app.name,
    summaryFile,
    currentRunId,
    currentRunAttempt,
    eventName,
    reconciledRun,
    github,
    maxJobLookups,
  });

  if (state?.app !== app.name || state?.sha !== sha) {
    fail("INVALID_INPUT", "Release state does not match target app or commit.");
  }
  const liveProductionId = state.previousProductionId ?? null;
  const config = buildReleaseConfig(
    projectConfig,
    liveProductionId,
    state.expectedPriorFirstReleaseIds,
  );

  const workDir = await createPrivateWorkDir(tempBase, app.name);
  const stageJournal = join(workDir, `${app.name}-stage.journal.jsonl`);
  let stagedDeploymentId = null;

  const recordSummary = (status, mutationUncertain, errorCode, phase) =>
    writeSanitizedSummary(summaryFile, {
      app: app.name,
      sha,
      phase,
      status,
      mutationUncertain,
      previousProductionId: liveProductionId,
      stagedDeploymentId,
      runId: currentRunId,
      runAttempt: currentRunAttempt,
      at: new Date(now()).toISOString(),
      errorCode,
    });

  try {
    if (retryMarker) await rm(retryMarker, { force: true });
    await recordSummary("in-progress", true, undefined, "stage-intent");
    const stageReport = await releaseVercel(
      {
        action: "stage",
        expectedAliasRequest: state.aliasRequest,
        app,
        config,
        sha,
        journalPath: stageJournal,
        useWorkflowBuildSelection: true,
      },
      { vercel, qualify, checkout },
    );

    stagedDeploymentId = stageReport.stagedDeploymentId ?? null;
    if (!isMatch(DEPLOYMENT_ID, stagedDeploymentId)) {
      fail(
        "STAGE_FAILED",
        "Vercel stage request did not return a deployment ID.",
      );
    }

    await recordSummary("in-progress", false, undefined, "stage-accepted");
    await markRetrySafe(retryMarker);
    return { ...state, stagedDeploymentId };
  } catch (error) {
    const safeError = classifyError(error, "stage-intent");
    const journalAbsent = await isJournalAbsent(stageJournal);
    const unresolved = !journalAbsent;
    if (journalAbsent) await markRetrySafe(retryMarker);
    await recordSummary("failed", unresolved, safeError.code, "stage-intent");
    throw safeError;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function runQualifyPhase(
  {
    app,
    sha,
    projectConfig,
    summaryFile,
    state,
    currentRunId = null,
    currentRunAttempt = 1,
  },
  {
    vercel = vercelApi,
    github = githubApi,
    qualify = (commit) => requireReleaseChecks(commit, github),
    checkout,
    fetchImpl = fetch,
    pollIntervalMs = 5_000,
    readyTimeoutMs = 15 * 60_000,
    retryDelayMs = 2_000,
    sleep = delay,
    now = Date.now,
  } = {},
) {
  validateReleaseBasics(app, sha);
  if (
    state?.app !== app.name ||
    state?.sha !== sha ||
    !isMatch(DEPLOYMENT_ID, state?.stagedDeploymentId)
  ) {
    fail("INVALID_INPUT", "Missing staged deployment ID in release state.");
  }
  const liveProductionId = state.previousProductionId ?? null;
  const stagedDeploymentId = state.stagedDeploymentId;
  const config = buildReleaseConfig(
    projectConfig,
    liveProductionId,
    state.expectedPriorFirstReleaseIds,
  );
  let phase = "stage-accepted";

  const recordSummary = (status, errorCode) =>
    writeSanitizedSummary(summaryFile, {
      app: app.name,
      sha,
      phase,
      status,
      mutationUncertain: false,
      previousProductionId: liveProductionId,
      stagedDeploymentId,
      runId: currentRunId,
      runAttempt: currentRunAttempt,
      at: new Date(now()).toISOString(),
      errorCode,
    });

  try {
    const readyDeployment = await waitForDeploymentReady(stagedDeploymentId, {
      vercel,
      pollIntervalMs,
      timeoutMs: readyTimeoutMs,
      sleep,
      now,
    });
    phase = "staged-ready";
    await recordSummary("in-progress");

    const project = await vercel(
      `/v9/projects/${projectConfig.projectId}?rollbackInfo=true`,
    );

    const inspectReport = await releaseVercel(
      {
        action: "inspect",
        app,
        config,
        sha,
        deploymentId: stagedDeploymentId,
      },
      { vercel, qualify, checkout },
    );

    const checks = await qualifyStagedDeployment({
      app,
      deployment: readyDeployment,
      project,
      projectConfig,
      fetchImpl,
      retryDelayMs,
      sleep,
    });
    phase = "qualified";
    const receipt = {
      at: new Date(now()).toISOString(),
      app: app.name,
      deploymentId: stagedDeploymentId,
      sourceRevision: sha,
      configurationSha256: inspectReport.configurationSha256,
      runtimeQualified: true,
      checks,
    };
    await recordSummary("in-progress");
    return { ...state, receipt };
  } catch (error) {
    const safeError = classifyError(error, phase);
    await recordSummary("failed", safeError.code);
    throw safeError;
  }
}

async function runPromotePhase(
  {
    app,
    sha,
    projectConfig,
    summaryFile,
    state,
    currentRunId = null,
    currentRunAttempt = 1,
    eventName = "",
    reconciledRun = "",
    tempBase = process.env.RUNNER_TEMP || tmpdir(),
    retryMarker,
    repoRoot = root,
  },
  {
    vercel = vercelApi,
    github = githubApi,
    qualify = (commit) => requireReleaseChecks(commit, github),
    checkRange = checkReleaseRangeWith(github, repoRoot),
    checkout,
    fetchImpl = fetch,
    livePollIntervalMs = 3_000,
    liveTimeoutMs = 60_000,
    maxJobLookups = 100,
    sleep = delay,
    now = Date.now,
  } = {},
) {
  validateReleaseBasics(app, sha);
  await checkPriorMutationIntent({
    appName: app.name,
    summaryFile,
    currentRunId,
    currentRunAttempt,
    eventName,
    reconciledRun,
    github,
    maxJobLookups,
  });

  if (
    state?.app !== app.name ||
    state?.sha !== sha ||
    !isMatch(DEPLOYMENT_ID, state?.stagedDeploymentId) ||
    !state?.receipt ||
    typeof state.receipt !== "object"
  ) {
    fail("INVALID_INPUT", "Missing qualified staged release state.");
  }
  const liveProductionId = state.previousProductionId ?? null;
  const stagedDeploymentId = state.stagedDeploymentId;
  const config = buildReleaseConfig(
    projectConfig,
    liveProductionId,
    state.expectedPriorFirstReleaseIds,
  );

  const workDir = await createPrivateWorkDir(tempBase, app.name);
  const promoteJournal = join(workDir, `${app.name}-promote.journal.jsonl`);
  let phase = "promote-intent";

  const recordSummary = (status, mutationUncertain, errorCode) =>
    writeSanitizedSummary(summaryFile, {
      app: app.name,
      sha,
      phase,
      status,
      mutationUncertain,
      previousProductionId: liveProductionId,
      stagedDeploymentId,
      runId: currentRunId,
      runAttempt: currentRunAttempt,
      at: new Date(now()).toISOString(),
      errorCode,
    });

  // Admission qualifies the release commit twice; each time, the pull
  // requests since live production are checked first, so main and Quality
  // stay the last GitHub reads before promotion.
  const qualifyRelease = async (commit) => {
    // A domain added or moved since the check would bring commits the range
    // missed.
    const bindings = await readServedBindings(
      app,
      projectConfig.projectId,
      vercel,
    );
    if (JSON.stringify(bindings) !== JSON.stringify(state.servedBindings))
      fail(
        "REVIEW_CHECK_FAILED",
        `The production domains of ${app.name} changed during the release. Run the release again.`,
      );
    await checkPullRequestsInRange({
      app,
      starts: state.rangeStarts,
      sha: commit,
      checkRange,
    });
    return qualify(commit);
  };

  try {
    if (retryMarker) await rm(retryMarker, { force: true });
    await recordSummary("in-progress", true);
    await releaseVercel(
      {
        action: "promote",
        app,
        config,
        sha,
        deploymentId: stagedDeploymentId,
        receipt: state.receipt,
        journalPath: promoteJournal,
        expectedAliasRequest: state.aliasRequest,
      },
      { vercel, qualify: qualifyRelease, checkout, sleep, now },
    );
    phase = "promote-accepted";
    await recordSummary("in-progress", true);

    const live = await verifyLiveProduction({
      app,
      projectId: projectConfig.projectId,
      deploymentId: stagedDeploymentId,
      vercel,
      fetchImpl,
      pollIntervalMs: livePollIntervalMs,
      timeoutMs: liveTimeoutMs,
      sleep,
      now,
    });

    phase = "promoted";
    await recordSummary("promoted", false);
    return formatPublicResult({
      app: app.name,
      sha,
      previousProductionId: liveProductionId,
      previousProductionSha: state.previousProductionSha ?? null,
      deploymentId: stagedDeploymentId,
      status: "promoted",
      live,
    });
  } catch (error) {
    const safeError = classifyError(error, phase);
    const journalAbsent = await isJournalAbsent(promoteJournal);
    const unresolved = !journalAbsent;
    if (journalAbsent) await markRetrySafe(retryMarker);
    await recordSummary("failed", unresolved, safeError.code);
    throw safeError;
  } finally {
    // Always remove raw Vercel mutation journals from runner temp so private
    // provider responses are never left on disk or uploaded publicly.
    await rm(workDir, { recursive: true, force: true });
  }
}

export async function releaseVercelInCi(
  {
    app,
    sha,
    projectConfig,
    force = false,
    summaryFile,
    currentRunId = null,
    currentRunAttempt = 1,
    eventName = "",
    reconciledRun = "",
    supersedeRollback = false,
    tempBase = process.env.RUNNER_TEMP || tmpdir(),
    retryMarker,
    repoRoot = root,
  },
  deps = {},
) {
  const commonInput = {
    app,
    sha,
    projectConfig,
    force,
    supersedeRollback,
    summaryFile,
    currentRunId,
    currentRunAttempt,
    eventName,
    reconciledRun,
    tempBase,
    retryMarker,
    repoRoot,
  };

  await markRetrySafe(retryMarker);
  const checked = await runCheckPhase(commonInput, deps);
  if (!checked.shouldDeploy) {
    return checked.result;
  }
  const staged = checked.shouldStage
    ? await runStagePhase({ ...commonInput, state: checked.state }, deps)
    : checked.state;
  const qualified = await runQualifyPhase(
    { ...commonInput, state: staged },
    deps,
  );
  return runPromotePhase({ ...commonInput, state: qualified }, deps);
}

function parseArgs(argv) {
  const options = { force: false, supersedeRollback: false };
  const usage =
    "Usage: node scripts/release-vercel-ci.mjs --app <name> [--summary-file <file>] [--reconciled-run <run-attempt>] [--force] [--supersede-rollback]";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--force") {
      options.force = true;
      continue;
    }
    if (arg === "--supersede-rollback") {
      options.supersedeRollback = true;
      continue;
    }
    if (
      !["--app", "--summary-file", "--reconciled-run"].includes(arg) ||
      !argv[i + 1] ||
      options[arg]
    )
      fail("INVALID_INPUT", usage);
    options[arg] = argv[++i];
  }
  if (!options["--app"]) fail("INVALID_INPUT", usage);
  return {
    app: options["--app"],
    summaryFile: options["--summary-file"],
    reconciledRun: options["--reconciled-run"],
    force: options.force,
    supersedeRollback: options.supersedeRollback,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const app = deployments.applications.find(
    (item) => item.name === options.app && item.platform === "vercel",
  );
  if (!app) {
    fail(
      "INVALID_INPUT",
      `Application "${options.app}" is not a plain Vercel application in deployments.json.`,
    );
  }
  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sha = process.env.RELEASE_SHA || git(["rev-parse", "HEAD"]);
  const inActions = process.env.GITHUB_ACTIONS === "true";
  validateReleaseEvent(
    process.env,
    inActions
      ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"))
      : {},
    sha,
  );
  let currentRunId = null;
  let currentRunAttempt = 1;
  if (inActions) {
    currentRunId = parsePositiveInt(process.env.GITHUB_RUN_ID);
    currentRunAttempt = parsePositiveInt(process.env.GITHUB_RUN_ATTEMPT);
    if (!currentRunId || !currentRunAttempt) {
      fail(
        "INVALID_INPUT",
        "GitHub Actions release requires valid GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT.",
      );
    }
  }
  const checkout = async (expected) => {
    if (
      git(["rev-parse", "HEAD"]) !== expected ||
      git(["status", "--porcelain", "--untracked-files=normal"])
    ) {
      fail("INVALID_INPUT", "Release requires a clean exact-source checkout.");
    }
  };
  const projectConfig = resolveProjectConfig(app.name, process.env);
  const result = await releaseVercelInCi(
    {
      app,
      sha,
      projectConfig,
      force: options.force,
      supersedeRollback: options.supersedeRollback,
      ...(inActions && process.env.RELEASE_WORK_DIR
        ? {
            tempBase: process.env.RELEASE_WORK_DIR,
            retryMarker: join(process.env.RELEASE_WORK_DIR, "retry-safe"),
          }
        : {}),
      summaryFile: options.summaryFile,
      currentRunId,
      currentRunAttempt,
      eventName: process.env.GITHUB_EVENT_NAME ?? "",
      reconciledRun: options.reconciledRun,
    },
    { checkout },
  );
  console.log(JSON.stringify(formatPublicResult(result)));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main().catch((error) => {
    const safe =
      error instanceof ReleaseCiError
        ? error
        : new ReleaseCiError("INTERNAL_ERROR", "Release failed.");
    console.error(`[${safe.code}] ${safe.message}`);
    process.exitCode = 1;
  });
}
