import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  githubApi,
  requireReleaseChecks,
  validateReleaseEvent,
} from "./require-release-checks.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const fail = (message) => {
  throw new Error(message);
};
const identifiers = {
  team: /^team_[A-Za-z0-9-]+$/,
  prj: /^prj_[A-Za-z0-9-]+$/,
  dpl: /^dpl_[A-Za-z0-9-]+$/,
  chk: /^chk_[A-Za-z0-9-]+$/,
};
const id = (value, prefix) =>
  typeof value === "string" && identifiers[prefix].test(value);
const SHA = /^[a-f0-9]{40}$/;
const TERMINAL_STATES = new Set(["READY", "ERROR", "CANCELED"]);
export const PENDING_ALIAS_STATUSES = new Set([
  "pending",
  "in-progress",
  "queued",
]);

export function isProductionGitDeployment(deployment, deploymentId, project) {
  const source = deployment?.gitSource;
  return (
    deployment?.id === deploymentId &&
    deployment.project?.id === project.id &&
    deployment.team?.id === project.accountId &&
    deployment.name === project.name &&
    deployment.target === "production" &&
    source?.type === "github" &&
    typeof source.sha === "string" &&
    SHA.test(source.sha) &&
    source.ref === "main" &&
    Number.isSafeInteger(project.link?.repoId) &&
    project.link.repoId > 0 &&
    source.repoId === project.link.repoId &&
    deployment.meta?.githubCommitOrg === "bentbrain" &&
    deployment.meta.githubCommitRepo === "bent-mono" &&
    deployment.meta.githubCommitSha === source.sha
  );
}

export function isTerminalDeployment(listState, readyState) {
  return TERMINAL_STATES.has(listState) && TERMINAL_STATES.has(readyState);
}

const validPriorFirstReleaseIds = (config) => {
  const prior = config.expectedPriorFirstReleaseIds;
  if (prior === undefined) return true;
  if (
    config.firstRelease !== true ||
    !Array.isArray(prior) ||
    prior.length === 0
  )
    return false;
  return (
    prior.every((entry) => id(entry, "dpl")) &&
    new Set(prior).size === prior.length
  );
};
const validProductionAnchor = (config) =>
  (config.firstRelease === undefined ||
    typeof config.firstRelease === "boolean") &&
  (config.firstRelease === true
    ? config.expectedProductionId === null
    : id(config.expectedProductionId, "dpl")) &&
  validPriorFirstReleaseIds(config);
function productionId(project) {
  const target = project.targets?.production;
  if (target === undefined || target === null) return null;
  if (!id(target.id, "dpl")) fail("Malformed current production target.");
  return target.id;
}
const canonical = (value) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );

export function configurationHash(project, checks) {
  const fields = [
    "id",
    "accountId",
    "name",
    "rootDirectory",
    "nodeVersion",
    "framework",
    "sourceFilesOutsideRootDirectory",
    "installCommand",
    "buildCommand",
    "outputDirectory",
    "link",
    "env",
    "ssoProtection",
    "passwordProtection",
    "trustedIps",
    "trustedSources",
  ];
  return createHash("sha256")
    .update(
      canonical({
        project: Object.fromEntries(
          fields.map((key) => [key, project[key] ?? null]),
        ),
        checks,
      }),
    )
    .digest("hex");
}

export function validateTarget({
  app,
  config,
  project,
  deployment,
  deploymentId,
  sha,
  inspection = false,
}) {
  if (
    !SHA.test(sha) ||
    !id(config.teamId, "team") ||
    !id(config.projectId, "prj") ||
    !validProductionAnchor(config) ||
    !id(config.requiredCheckId, "chk")
  )
    fail("Invalid protected release configuration.");
  if (
    project.id !== config.projectId ||
    project.accountId !== config.teamId ||
    project.name !== app.project ||
    project.rootDirectory !== app.directory ||
    project.nodeVersion !== "24.x" ||
    project.sourceFilesOutsideRootDirectory !== true ||
    project.link?.type !== "github" ||
    project.link.org !== "bentbrain" ||
    project.link.repo !== "bent-mono" ||
    project.link.productionBranch !== "main"
  )
    fail("Vercel project does not match the monorepo application.");
  if (
    !isProductionGitDeployment(deployment, deploymentId, project) ||
    deployment.readyState !== "READY" ||
    deployment.nodeVersion !== "24.x" ||
    deployment.gitSource.sha !== sha
  )
    fail("Deployment is not the exact qualified production source.");
  if (
    productionId(project) !== config.expectedProductionId &&
    !(inspection && productionId(project) === deployment.id)
  )
    fail("Current production changed.");
}

/**
 * The Fitness runtime receipt's `recordsContract`: the staged deployment's
 * `/api/contract` reply. It proves the deployment reads the stored records
 * contract, so schema.sql was applied, and that it understands the
 * contract its source declares.
 */
function validateRecordsContract(check, { deployment, recordsContract }) {
  const body = check?.body;
  if (
    !Number.isSafeInteger(recordsContract) ||
    check?.status !== 200 ||
    !body ||
    typeof body !== "object" ||
    body.deployment !== deployment.id ||
    body.highest !== recordsContract ||
    !Number.isSafeInteger(body.minimum) ||
    body.minimum < 1 ||
    body.minimum > body.highest
  )
    fail(
      "Fitness runtime qualification must record the staged deployment's /api/contract reply with the records contract its source declares.",
    );
}

export function validateRuntime(
  receipt,
  { app, deployment, sha, fingerprint, recordsContract, now = Date.now() },
) {
  if (!receipt || typeof receipt !== "object")
    fail("A protected runtime qualification receipt is required.");
  const at = Date.parse(receipt.at);
  if (
    !Number.isFinite(at) ||
    at > now ||
    now - at > 24 * 60 * 60 * 1000 ||
    receipt.app !== app.name ||
    receipt.deploymentId !== deployment.id ||
    receipt.sourceRevision !== sha ||
    receipt.configurationSha256 !== fingerprint ||
    receipt.runtimeQualified !== true
  )
    fail(
      "Runtime qualification is missing, stale or bound to different inputs.",
    );
  const required =
    app.name === "stay"
      ? [
          "hostPrivateGuide",
          "hostPhotos",
          "hostDraftEditorLoads",
          "guestGuidePhotos",
          "guestEditorDenied",
        ]
      : app.name === "fitness"
        ? ["applicationSmoke", "guidePictures"]
        : ["applicationSmoke"];
  if (required.some((name) => receipt.checks?.[name] !== true))
    fail("Application runtime checks have not passed.");
  if (app.name === "fitness")
    validateRecordsContract(receipt.checks?.recordsContract, {
      deployment,
      recordsContract,
    });
}

/** The records contract Fitness's source at the checkout declares. */
export async function fitnessRecordsContract(checkout = root) {
  const source = await readFile(
    resolve(checkout, "packages/fitness-contracts/src/app.ts"),
    "utf8",
  );
  const match = /^export const appContract = (\d+);$/m.exec(source);
  if (!match) fail("The Fitness source declares no records contract.");
  return Number(match[1]);
}

const REQUIRED_CHECK_NAMES = new Set([
  "Release qualification",
  "Monorepo Quality deployment-alias",
]);

function requiredPolicy(config, definitions) {
  if (!Array.isArray(definitions)) fail("Malformed Vercel check inventory.");
  const selected = definitions.filter(
    (check) => check.id === config.requiredCheckId,
  );
  if (
    selected.length !== 1 ||
    !REQUIRED_CHECK_NAMES.has(selected[0].name) ||
    selected[0].source?.kind !== "git-provider" ||
    selected[0].source.provider !== "github" ||
    selected[0].source.externalCheckName !== "Release qualification" ||
    selected[0].blocks !== "deployment-alias" ||
    canonical(selected[0].targets) !== '["production"]' ||
    selected[0].projectId !== config.projectId ||
    selected[0].ownerId !== config.teamId
  )
    fail("Required Vercel check policy changed.");
}

export function validateNativeChecks(config, definitions, runs, deployment) {
  requiredPolicy(config, definitions);
  if (!Array.isArray(runs)) fail("Malformed Vercel check inventory.");
  if (
    runs.some(
      (run) => !definitions.some((definition) => definition.id === run.checkId),
    )
  )
    fail("An unknown native check run requires investigation.");
  for (const definition of definitions.filter(
    (check) =>
      check.blocks !== "none" &&
      check.targets?.some((target) => ["production", "all"].includes(target)),
  )) {
    const matches = runs.filter((run) => run.checkId === definition.id);
    // Manual staged releases validate the authoritative GitHub result directly.
    // Auto-assignment is disabled during staging, so its GitHub mirror may not exist.
    // An existing unsuccessful mirror, or any other missing blocking check, still stops release.
    if (definition.id === config.requiredCheckId && matches.length === 0)
      continue;
    if (
      matches.length !== 1 ||
      matches[0].deploymentId !== deployment.id ||
      matches[0].projectId !== config.projectId ||
      matches[0].ownerId !== config.teamId ||
      matches[0].status !== "completed" ||
      matches[0].conclusion !== "succeeded"
    ) {
      fail("A native blocking check is missing, ambiguous or unsuccessful.");
    }
  }
}

function inventoryHead(result) {
  if (!Array.isArray(result.deployments))
    fail("Malformed production deployment inventory.");
  const next = result.pagination?.next ?? null;
  if (next !== null && (!Number.isSafeInteger(next) || next <= 0))
    fail("Ambiguous production deployment pagination.");
  return canonical({ deployments: result.deployments, next });
}

async function deploymentInventory(vercel, projectId) {
  const deployments = [];
  let head;
  let until;
  for (let page = 0; page < 100; page++) {
    const result = await vercel(
      `/v6/deployments?projectId=${projectId}&target=production&limit=100${until ? `&until=${until}` : ""}`,
    );
    if (!Array.isArray(result.deployments))
      fail("Malformed production deployment inventory.");
    if (page === 0) head = inventoryHead(result);
    deployments.push(...result.deployments);
    if (!result.pagination?.next) return { deployments, head };
    if (
      !Number.isSafeInteger(result.pagination.next) ||
      result.pagination.next <= 0 ||
      (until && result.pagination.next >= until)
    )
      fail("Ambiguous production deployment pagination.");
    until = result.pagination.next;
  }
  fail("Production inventory exceeds the safe pagination limit.");
}

async function verifyFirstReleaseInventory({
  deployments,
  config,
  action,
  deploymentId,
  project,
  vercel,
}) {
  const expected = new Set(config.expectedPriorFirstReleaseIds ?? []);
  if (action === "promote") expected.add(deploymentId);
  const mismatch = () =>
    fail(
      "First release requires empty production history before staging and only its candidate before promotion, except for verified recovery deployments.",
    );

  if (
    deployments.length !== expected.size ||
    (action === "promote" &&
      config.expectedPriorFirstReleaseIds?.includes(deploymentId))
  ) {
    mismatch();
  }
  for (const item of deployments) {
    const itemId = item?.uid ?? item?.id;
    if (
      !expected.delete(itemId) ||
      (item.uid && item.id && item.uid !== item.id)
    )
      mismatch();
  }

  for (const item of deployments) {
    const itemId = item.uid ?? item.id;
    if (action === "promote" && itemId === deploymentId) continue;
    const prior = await vercel(
      `/v13/deployments/${itemId}?withGitRepoInfo=true`,
    );
    if (
      !isProductionGitDeployment(prior, itemId, project) ||
      !isTerminalDeployment(item.state, prior.readyState)
    ) {
      fail(
        "First release recovery requires verified terminal production deployments from main.",
      );
    }
  }
}

export async function protectedJson(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0
    )
      fail("Release inputs must be private files owned by the operator.");
    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

async function releaseJournal(path) {
  const parent = await realpath(dirname(path));
  const metadata = await stat(parent);
  if (
    metadata.uid !== process.getuid() ||
    (metadata.mode & 0o077) !== 0 ||
    parent === resolve(root) ||
    parent.startsWith(`${resolve(root)}${sep}`)
  ) {
    fail(
      "Release journals require a private operator directory outside the source checkout.",
    );
  }
  return open(path, "wx", 0o600);
}

// Production builds come only from the release routes. A Git push to main
// would otherwise build production, and while automatic domain assignment was
// on (as promoting out of a rollback can leave it) that build would go live
// unchecked. Vercel builds a branch when any matching rule enables it, so
// every rule must disable deployments and one must name main.
export function gitProductionBuildsDisabled(vercelConfig) {
  const enabled = vercelConfig?.git?.deploymentEnabled;
  return (
    enabled === false ||
    (enabled !== null &&
      typeof enabled === "object" &&
      !Array.isArray(enabled) &&
      enabled.main === false &&
      Object.values(enabled).every((value) => value === false))
  );
}

async function readVercelConfig(app) {
  try {
    return JSON.parse(
      await readFile(resolve(root, app.directory, "vercel.json"), "utf8"),
    );
  } catch {
    return null;
  }
}

export async function releaseVercel(
  {
    action,
    app,
    config,
    deploymentId,
    receipt,
    journalPath,
    sha,
    recordsContract,
    useWorkflowBuildSelection = false,
    expectedAliasRequest,
  },
  {
    vercel,
    qualify,
    checkout,
    readAppConfig = readVercelConfig,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    now = Date.now,
  },
) {
  if (
    !["inspect", "stage", "promote"].includes(action) ||
    app.platform !== "vercel" ||
    !id(config.projectId, "prj") ||
    !id(config.teamId, "team") ||
    !validProductionAnchor(config) ||
    !id(config.requiredCheckId, "chk") ||
    (action !== "stage" && !id(deploymentId, "dpl")) ||
    (action !== "inspect" &&
      (typeof journalPath !== "string" || !isAbsolute(journalPath)))
  )
    fail("Unsupported release target, journal or action.");
  await checkout(sha);
  if (
    action !== "inspect" &&
    !gitProductionBuildsDisabled(await readAppConfig(app))
  )
    fail(
      `Git deployments of main must be off for ${app.name}: set "git": { "deploymentEnabled": { "main": false } } in its vercel.json.`,
    );
  const quality = await qualify(sha);
  const project = await vercel(
    `/v9/projects/${config.projectId}?rollbackInfo=true`,
  );
  if (action === "stage") {
    if (
      project.id !== config.projectId ||
      project.accountId !== config.teamId ||
      project.name !== app.project ||
      project.rootDirectory !== app.directory ||
      project.autoAssignCustomDomains !== false ||
      project.nodeVersion !== "24.x" ||
      project.sourceFilesOutsideRootDirectory !== true ||
      project.link?.type !== "github" ||
      productionId(project) !== config.expectedProductionId ||
      project.link?.org !== "bentbrain" ||
      project.link.repo !== "bent-mono" ||
      project.link.productionBranch !== "main"
    )
      fail(
        "Stage requires the frozen monorepo project with automatic assignment disabled.",
      );
  }
  const definitions = await vercel(`/v2/projects/${config.projectId}/checks`);
  requiredPolicy(config, definitions.checks);
  const fingerprint = configurationHash(project, definitions.checks);
  let deployment;
  let nativeMirrorPresent;
  if (action !== "stage") {
    deployment = await vercel(
      `/v13/deployments/${deploymentId}?withGitRepoInfo=true`,
    );
    validateTarget({
      app,
      config,
      project,
      deployment,
      deploymentId,
      sha,
      inspection: action === "inspect",
    });
    const runs = await vercel(`/v2/deployments/${deploymentId}/check-runs`);
    validateNativeChecks(config, definitions.checks, runs.runs, deployment);
    nativeMirrorPresent = runs.runs.some(
      (run) => run.checkId === config.requiredCheckId,
    );
    if (action === "promote")
      validateRuntime(receipt, {
        app,
        deployment,
        sha,
        fingerprint,
        recordsContract,
      });
  }
  const report = {
    app: app.name,
    sha,
    deploymentId,
    configurationSha256: fingerprint,
    quality,
    nativeMirrorPresent,
    isCurrentProduction: project.targets?.production?.id === deploymentId,
  };
  if (action === "inspect") return report;
  // Read potentially long history before final source admission. Its newest
  // page is checked again below, so a build created while paging is not missed.
  const inventory = await deploymentInventory(vercel, config.projectId);
  if (config.firstRelease === true) {
    await verifyFirstReleaseInventory({
      deployments: inventory.deployments,
      config,
      action,
      deploymentId,
      project,
      vercel,
    });
  }
  await checkout(sha);
  const finalQuality = await qualify(sha);
  if (canonical(finalQuality) !== canonical(quality))
    fail("Quality qualification changed during admission.");
  // GitHub admission performs several asynchronous reads. Refresh provider
  // admission afterwards, so changes during qualification cannot use an old
  // settings, check-policy or deployment snapshot to authorize mutation.
  const [
    finalProject,
    finalDefinitions,
    finalDeployment,
    finalRuns,
    finalInventoryHead,
  ] = await Promise.all([
    vercel(`/v9/projects/${config.projectId}?rollbackInfo=true`),
    vercel(`/v2/projects/${config.projectId}/checks`),
    action === "promote"
      ? vercel(`/v13/deployments/${deploymentId}?withGitRepoInfo=true`)
      : null,
    action === "promote"
      ? vercel(`/v2/deployments/${deploymentId}/check-runs`)
      : null,
    vercel(
      `/v6/deployments?projectId=${config.projectId}&target=production&limit=100`,
    ),
  ]);
  requiredPolicy(config, finalDefinitions.checks);
  if (inventoryHead(finalInventoryHead) !== inventory.head)
    fail("Production deployment inventory changed during admission.");
  if (
    inventory.deployments.some(
      (item) =>
        ["INITIALIZING", "QUEUED", "BUILDING"].includes(item.state) ||
        (action === "promote" && item.created > deployment.createdAt),
    )
  )
    fail(
      "Production has concurrent or newer deployment work, or an incomplete inventory.",
    );
  if (
    configurationHash(finalProject, finalDefinitions.checks) !== fingerprint ||
    productionId(finalProject) !== config.expectedProductionId ||
    finalProject.autoAssignCustomDomains !== false ||
    (finalProject.lastAliasRequest &&
      finalProject.lastAliasRequest.jobStatus !== "succeeded") ||
    // A rollback or promotion since the release was checked.
    (expectedAliasRequest !== undefined &&
      canonical(finalProject.lastAliasRequest ?? null) !==
        canonical(expectedAliasRequest))
  )
    fail("Release settings or production changed during admission.");
  if (action === "promote") {
    deployment = finalDeployment;
    validateTarget({
      app,
      config,
      project: finalProject,
      deployment,
      deploymentId,
      sha,
    });
    validateNativeChecks(
      config,
      finalDefinitions.checks,
      finalRuns.runs,
      deployment,
    );
    validateRuntime(receipt, {
      app,
      deployment,
      sha,
      fingerprint,
      recordsContract,
    });
  }
  await checkout(sha);
  // Promoting out of an Instant Rollback can turn automatic production domain
  // assignment back on. Git builds of main are off, and every release refuses
  // to stage or promote while assignment is on, so this restores the setting
  // for the next release rather than guarding this one. A read can lag the
  // promotion, so after waiting up to a minute for the promotion's own alias
  // request to finish, assignment is turned off whatever a read shows.
  const restoreManualAssignment = async (handle) => {
    // Each read and pause fits in the time left, so the update goes out
    // within the minute.
    const deadline = now() + 60_000;
    const remaining = () => Math.max(0, deadline - now());
    while (remaining() > 0) {
      const project = await vercel(
        `/v9/projects/${config.projectId}?rollbackInfo=true`,
        "GET",
        undefined,
        { timeoutMs: remaining() },
      ).catch(() => null);
      const request = project?.lastAliasRequest;
      if (
        request?.toDeploymentId === deploymentId &&
        !PENDING_ALIAS_STATUSES.has(request.jobStatus)
      )
        break;
      const pause = Math.min(3_000, remaining());
      if (pause > 0) await sleep(pause);
    }
    await handle.writeFile(
      JSON.stringify({ status: "auto-assignment-restore-intent" }) + "\n",
    );
    await handle.sync();
    await vercel(`/v9/projects/${config.projectId}`, "PATCH", {
      autoAssignCustomDomains: false,
    });
    const restored = await vercel(
      `/v9/projects/${config.projectId}?rollbackInfo=true`,
    );
    if (restored?.autoAssignCustomDomains !== false)
      fail(
        "Automatic production domain assignment stayed on after promotion; turn it off in the Vercel project before the next release.",
      );
    await handle.writeFile(
      JSON.stringify({ status: "auto-assignment-restored" }) + "\n",
    );
    await handle.sync();
  };
  const handle = await releaseJournal(journalPath);
  try {
    await handle.writeFile(
      JSON.stringify({
        ...report,
        action,
        at: new Date().toISOString(),
        status: "intent-recorded-no-retry",
      }) + "\n",
    );
    await handle.sync();
    // Exactly one mutation. A timeout/HTTP error leaves the journal intact and
    // requires inspection, never an automatic retry or a force/alias fallback.
    const result =
      action === "stage"
        ? await vercel("/v13/deployments", "POST", {
            name: app.project,
            project: config.projectId,
            target: "production",
            // GitHub Actions compares against verified live production before staging.
            ...(useWorkflowBuildSelection
              ? { projectSettings: { commandForIgnoringBuildStep: "exit 1" } }
              : {}),
            gitSource: {
              type: "github",
              repoId: finalProject.link.repoId,
              ref: "main",
              sha,
            },
          })
        : await vercel(
            `/v10/projects/${config.projectId}/promote/${deploymentId}`,
            "POST",
            {},
          ).catch(async (error) => {
            // A promotion whose reply was lost may still have happened. The
            // attempt stays unresolved for an operator either way.
            await restoreManualAssignment(handle).catch(() => {});
            throw error;
          });
    await handle.writeFile(
      JSON.stringify({ status: "accepted-readback-required", result }) + "\n",
    );
    await handle.sync();
    if (action === "promote") await restoreManualAssignment(handle);
    const stagedId =
      action === "stage" ? (result?.id ?? result?.uid) : undefined;
    return {
      ...report,
      ...(id(stagedId, "dpl") ? { stagedDeploymentId: stagedId } : {}),
      status: "accepted-readback-required",
    };
  } finally {
    await handle.close();
  }
}

export async function vercelApi(
  path,
  method = "GET",
  body,
  { timeoutMs = 30_000 } = {},
) {
  const token = process.env.VERCEL_TOKEN;
  const team = process.env.VERCEL_ORG_ID;
  if (!token || !id(team, "team") || !path.startsWith("/v"))
    fail("Scoped Vercel credentials are required.");
  const response = await fetch(
    `https://api.vercel.com${path}${path.includes("?") ? "&" : "?"}teamId=${team}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(Math.max(1, Math.min(30_000, timeoutMs))),
    },
  );
  if (!response.ok)
    throw Object.assign(
      new Error(
        `Vercel request failed with HTTP ${response.status}; inspect any recorded release intent before retrying.`,
      ),
      { status: response.status },
    );
  if (response.status === 204) return {};
  const text = await response.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new SyntaxError("Vercel returned an unreadable response.");
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [action, ...args] = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    if (
      ![
        "--app",
        "--config",
        "--deployment",
        "--qualification",
        "--journal",
      ].includes(name) ||
      !args[index + 1] ||
      options[name]
    )
      fail(
        "Usage: bun run release:vercel inspect|stage|promote --app <name> --config <private-file> [--deployment <id> --qualification <private-file> --journal <new-private-file>]",
      );
    options[name] = args[index + 1];
  }
  const applications = JSON.parse(
    await readFile(new URL("../deployments.json", import.meta.url), "utf8"),
  ).applications;
  const app = applications.find(
    (item) => item.name === options["--app"] && item.platform === "vercel",
  );
  if (!app)
    fail(
      "Select a plain Vercel application from deployments.json; paired application releases retain their guarded routes.",
    );
  const config = await protectedJson(options["--config"]);
  if (Object.hasOwn(config, "expectedPriorFirstReleaseIds"))
    fail(
      "Manual first release requires empty production history before staging and only its candidate before promotion.",
    );
  if (config.teamId !== process.env.VERCEL_ORG_ID)
    fail("Vercel credential scope and protected configuration disagree.");
  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sha = git(["rev-parse", "HEAD"]);
  validateReleaseEvent(
    process.env,
    process.env.GITHUB_ACTIONS === "true"
      ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"))
      : {},
    sha,
  );
  const checkout = async (expected) => {
    if (
      git(["rev-parse", "HEAD"]) !== expected ||
      git(["status", "--porcelain", "--untracked-files=normal"])
    )
      fail("Release requires a clean exact-source checkout.");
  };
  console.log(
    JSON.stringify(
      await releaseVercel(
        {
          action,
          app,
          config,
          sha,
          deploymentId: options["--deployment"],
          receipt: options["--qualification"]
            ? await protectedJson(options["--qualification"])
            : undefined,
          journalPath: options["--journal"],
          recordsContract:
            app.name === "fitness" ? await fitnessRecordsContract() : undefined,
        },
        {
          vercel: vercelApi,
          qualify: (sha) => requireReleaseChecks(sha, githubApi),
          checkout,
        },
      ),
    ),
  );
}
