import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lockfileChangeAffects } from "./release-lockfile-scope.mjs";
import { githubApi } from "./require-release-checks.mjs";

const REPOSITORY = "bentbrain/bent-mono";
const SHA = /^[a-f0-9]{40}$/;
const WORKFLOW_FILE = /^[a-z0-9][a-z0-9-]*\.yml$/;
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const IGNORED_ROOT_FILES = new Set([
  ".gitleaksignore",
  "README.md",
  "AGENTS.md",
  "LICENSE",
  "SOURCE_PROVENANCE.json",
  "deployments.json",
  ".gitignore",
  ".prettierignore",
  ".prettierrc.json",
]);

const IGNORED_ROOT_PREFIXES = [".github/", ".agents/", "docs/", "assets/"];

const IGNORED_SCRIPTS = new Set([
  "scripts/check-public-source.mjs",
  "scripts/check-sarif.mjs",
  "scripts/ci-check.mjs",
  "scripts/ci-scope.mjs",
  "scripts/format.mjs",
  "scripts/install-browsers.mjs",
  "scripts/install-playwright.mjs",
  "scripts/release-lockfile-scope.mjs",
  "scripts/release-scope.mjs",
  "scripts/release-vercel.mjs",
  "scripts/release-vercel-ci.mjs",
  "scripts/require-browser-suites.mjs",
  "scripts/require-ios-native.mjs",
  "scripts/require-no-pending-migrations.mjs",
  "scripts/require-release-checks.mjs",
  "scripts/vercel-ignore-build.mjs",
]);

function normalizePath(path) {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

function expandWorkspacePattern(root, pattern) {
  const segments = normalizePath(pattern).split("/").filter(Boolean);
  let current = [root];
  for (const segment of segments) {
    const next = [];
    for (const dir of current) {
      if (segment === "*") {
        let entries = [];
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith("."))
            next.push(join(dir, entry.name));
        }
      } else {
        const candidate = join(dir, segment);
        if (existsSync(candidate)) next.push(candidate);
      }
    }
    current = next;
  }
  return current;
}

export function loadWorkspaceGraph(root = DEFAULT_ROOT) {
  const rootManifest = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const patterns = Array.isArray(rootManifest.workspaces)
    ? rootManifest.workspaces
    : [];
  const byName = new Map();
  const byDir = new Map();
  for (const pattern of patterns) {
    for (const dir of expandWorkspacePattern(root, pattern)) {
      const manifestPath = join(dir, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.name !== "string" || !manifest.name) continue;
      const relDir = normalizePath(relative(root, dir));
      const deps = new Set();
      for (const section of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        const entries = manifest[section];
        if (!entries || typeof entries !== "object") continue;
        for (const depName of Object.keys(entries)) deps.add(depName);
      }
      const node = { name: manifest.name, dir: relDir, deps };
      byName.set(manifest.name, node);
      byDir.set(relDir, node);
    }
  }
  return { byName, byDir };
}

export function loadApplications(root = DEFAULT_ROOT) {
  const data = JSON.parse(readFileSync(join(root, "deployments.json"), "utf8"));
  if (!Array.isArray(data.applications))
    throw new Error("Malformed deployments.json.");
  return data.applications;
}

export function appInputDirectories(app, root = DEFAULT_ROOT) {
  const { byName, byDir } = loadWorkspaceGraph(root);
  const appDir = normalizePath(app.directory);
  const dirs = new Set([appDir]);
  // Nested product apps (such as products/drive/apps/web) own sibling product
  // configuration and packages under products/<product>/.
  const productMatch = /^products\/([^/]+)\//.exec(appDir);
  if (productMatch) dirs.add(`products/${productMatch[1]}`);

  const visited = new Set();
  const queue = [];
  const start = byDir.get(appDir);
  if (start) queue.push(start);

  while (queue.length > 0) {
    const node = queue.shift();
    if (!node || visited.has(node.name)) continue;
    visited.add(node.name);
    dirs.add(node.dir);
    for (const depName of node.deps) {
      const dep = byName.get(depName);
      if (dep && !visited.has(dep.name)) queue.push(dep);
    }
  }
  return [...dirs].sort();
}

export function fileAffectsApp(file, { app, inputDirs }) {
  const normalized = normalizePath(file);
  if (!normalized) return false;
  if (
    inputDirs.some(
      (dir) => normalized === dir || normalized.startsWith(`${dir}/`),
    )
  ) {
    return true;
  }
  if (
    normalized.startsWith("apps/") ||
    normalized.startsWith("products/") ||
    normalized.startsWith("packages/")
  ) {
    return false;
  }
  if (normalized.startsWith(".github/actions/setup/")) {
    return (
      app.platform === "cloudflare" || app.platform === "vercel-cloudflare"
    );
  }
  if (IGNORED_ROOT_PREFIXES.some((prefix) => normalized.startsWith(prefix)))
    return false;
  if (IGNORED_ROOT_FILES.has(normalized)) return false;
  if (/^scripts\/[^/]+\.test\.mjs$/.test(normalized)) return false;
  if (IGNORED_SCRIPTS.has(normalized)) return false;
  if (normalized === "scripts/vercel-bun.mjs") {
    return app.platform === "vercel" || app.platform === "vercel-cloudflare";
  }
  return true;
}

export function isAppAffected(
  appName,
  baseSha,
  headSha,
  { root = DEFAULT_ROOT, execute = execFileSync } = {},
) {
  const applications = loadApplications(root);
  const app = applications.find((item) => item.name === appName);
  if (!app) {
    return {
      app: appName ?? "",
      base: baseSha ?? null,
      head: headSha ?? null,
      affected: true,
      reason: "unknown application",
      matchedFiles: [],
    };
  }
  if (!SHA.test(headSha ?? "")) {
    return {
      app: app.name,
      base: baseSha ?? null,
      head: headSha ?? null,
      affected: true,
      reason: "head commit unavailable",
      matchedFiles: [],
    };
  }
  if (!SHA.test(baseSha ?? "") || /^0+$/.test(baseSha)) {
    return {
      app: app.name,
      base: baseSha ?? null,
      head: headSha,
      affected: true,
      reason: "previous deployment commit unavailable",
      matchedFiles: [],
    };
  }
  if (baseSha === headSha) {
    return {
      app: app.name,
      base: baseSha,
      head: headSha,
      affected: false,
      reason: "already deployed at head",
      matchedFiles: [],
    };
  }
  try {
    const git = (args) =>
      execute("git", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
      });
    const toplevel = git(["-C", root, "rev-parse", "--show-toplevel"]).trim();
    if (git(["-C", toplevel, "rev-parse", "HEAD"]).trim() !== headSha) {
      return {
        app: app.name,
        base: baseSha,
        head: headSha,
        affected: true,
        reason: "checkout head mismatch",
        matchedFiles: [],
      };
    }
    git(["-C", toplevel, "merge-base", "--is-ancestor", baseSha, headSha]);
    const files = git([
      "-C",
      toplevel,
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      baseSha,
      headSha,
    ])
      .split("\0")
      .filter(Boolean);
    const inputDirs = appInputDirectories(app, root);
    // The shared lockfile counts only when the change reaches this app's
    // installed packages.
    const lockfileAffects = (file) =>
      file !== "bun.lock" ||
      lockfileChangeAffects(
        git(["-C", toplevel, "show", `${baseSha}:bun.lock`]),
        git(["-C", toplevel, "show", `${headSha}:bun.lock`]),
        inputDirs,
      );
    const matchedFiles = files.filter(
      (file) =>
        fileAffectsApp(file, { app, inputDirs }) && lockfileAffects(file),
    );
    return {
      app: app.name,
      base: baseSha,
      head: headSha,
      affected: matchedFiles.length > 0,
      reason:
        matchedFiles.length > 0
          ? "application inputs changed"
          : "application inputs unchanged",
      matchedFiles,
    };
  } catch {
    return {
      app: app.name,
      base: baseSha,
      head: headSha,
      affected: true,
      reason: "change history unavailable",
      matchedFiles: [],
    };
  }
}

const TITLE_RELEASE_SHA = /\(([a-f0-9]{40})\)$/;
const UNCHANGED_DEPLOYMENT =
  /^Confirm unchanged deployment \(([a-f0-9]{40})\)$/;
// The previous release a run checked its pull requests from. A later run
// starts from it even when this run failed, so failures don't bury it.
export const PREVIOUS_RELEASE_STEP = "Previous release";
const ANCHOR_LABEL = /^[A-Za-z][A-Za-z ]{0,60}$/;
const anchorPattern = (label) => {
  if (!ANCHOR_LABEL.test(label ?? "")) throw new Error("Invalid anchor label.");
  return new RegExp(`^${label} \\(([a-f0-9]{40})\\)$`);
};
const DEFAULT_MAX_JOB_LOOKUPS = 20;
const RUN_PAGE_SIZE = 100;
const MAX_RUN_PAGES = 30;
// GitHub re-runs a workflow run only within 30 days of its first attempt and
// cancels any attempt after 35 days, so no run is active later than 65 days
// after it was created; one day is margin.
const RUN_ACTIVITY_WINDOW_MS = 66 * 24 * 60 * 60 * 1000;

function runTime(value) {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

// Reads a workflow's runs newest first, one page per call. The list is not
// filtered by branch, because GitHub caps filtered lists at 1,000 runs.
// Returns null when the history is malformed or changes while it is read.
function workflowHistoryReader(workflowFile, api) {
  const path = `/repos/${REPOSITORY}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=${RUN_PAGE_SIZE}`;
  const runs = [];
  const seen = new Set();
  let oldestCreated = Number.POSITIVE_INFINITY;
  let expectedTotal;
  let page = 0;
  return async () => {
    page++;
    const result = await api(
      `${path}&page=${page}`,
      "the previous deploy workflow runs",
    );
    const batch = result?.workflow_runs;
    const total = result?.total_count;
    if (!Array.isArray(batch) || batch.length > RUN_PAGE_SIZE) {
      throw new Error("Malformed workflow runs response.");
    }
    if (total !== undefined && (!Number.isSafeInteger(total) || total < 0))
      return null;
    if (page === 1) expectedTotal = total;
    else if (total !== expectedTotal) return null;
    for (const run of batch) {
      const created = runTime(run?.created_at);
      if (
        !Number.isSafeInteger(run?.id) ||
        run.id <= 0 ||
        seen.has(run.id) ||
        created === null ||
        created > oldestCreated
      )
        return null;
      seen.add(run.id);
      oldestCreated = created;
      runs.push(run);
    }
    const complete =
      batch.length < RUN_PAGE_SIZE ||
      (total !== undefined && total === runs.length);
    if (complete && total !== undefined && total !== runs.length) return null;
    return { runs, complete, oldestCreated };
  };
}

export async function previousWorkflowSha(
  workflowFile,
  {
    deployStep,
    currentRunId,
    currentRunAttempt = 1,
    maxJobLookups = DEFAULT_MAX_JOB_LOOKUPS,
    maxPages = MAX_RUN_PAGES,
    api = githubApi,
  } = {},
) {
  if (!WORKFLOW_FILE.test(workflowFile ?? ""))
    throw new Error("Invalid workflow filename.");
  if (typeof deployStep !== "string" || !deployStep.trim())
    throw new Error("A deploy step name is required.");
  if (!Number.isSafeInteger(maxJobLookups) || maxJobLookups < 1)
    throw new Error("Invalid maxJobLookups budget.");

  const expectedPath = `.github/workflows/${workflowFile}`;
  const current =
    currentRunId !== undefined && currentRunId !== ""
      ? Number(currentRunId)
      : null;

  // A rerun can follow an earlier attempt of the same workflow run that mutated production.
  if (Number(currentRunAttempt) !== 1) return null;

  const jobsCache = new Map();
  let jobLookups = 0;
  const lookupJobs = async (item) => {
    const key = `${item.id}-${item.run_attempt}`;
    if (jobsCache.has(key)) return jobsCache.get(key);
    if (jobLookups >= maxJobLookups) return undefined;
    jobLookups++;
    const jobsResult = await api(
      `/repos/${REPOSITORY}/actions/runs/${item.id}/attempts/${item.run_attempt}/jobs?per_page=100`,
      "the previous deploy workflow jobs",
    );
    if (!Array.isArray(jobsResult?.jobs))
      throw new Error("Malformed workflow jobs response.");
    jobsCache.set(key, jobsResult);
    return jobsResult;
  };

  // Walks the runs read so far by latest activity. Returns null when nothing
  // can be skipped safely, the released commit with the activity time of the
  // run it came from, or "none" when the runs read so far hold no answer.
  const decide = async (history) => {
    const attempts = [];
    for (const run of history) {
      if (
        run.head_branch !== "main" ||
        run.path !== expectedPath ||
        run.repository?.full_name !== REPOSITORY ||
        run.head_repository?.full_name !== REPOSITORY ||
        run.id === current
      )
        continue;
      if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1)
        return null;
      const updated = runTime(run.updated_at);
      if (updated === null || updated < runTime(run.created_at)) return null;
      attempts.push({ run, updated });
    }
    // GitHub lists runs by creation time. A rerun retains its ID and creation time.
    attempts.sort((a, b) => b.updated - a.updated);

    for (const [index, { run: item, updated }] of attempts.entries()) {
      if (updated === attempts[index + 1]?.updated) return null;
      // Any newer in-flight, failed, timed-out, or cancelled run leaves
      // production state uncertain; fail safe so reverts are never skipped.
      if (item.status !== "completed" || item.conclusion !== "success") {
        return null;
      }
      const titleMatch = TITLE_RELEASE_SHA.exec(item.display_title ?? "");
      if (!titleMatch) {
        // Legacy run without an exact RELEASE_SHA title; cannot safely skip past it.
        return null;
      }
      const jobsResult = await lookupJobs(item);
      // Preserve API budget and timeout headroom by refreshing once.
      if (jobsResult === undefined) return null;
      if (
        jobsResult.jobs.length === 0 ||
        (jobsResult.total_count !== undefined &&
          jobsResult.total_count !== jobsResult.jobs.length) ||
        jobsResult.jobs.some((job) => job?.status !== "completed")
      ) {
        return null;
      }
      const deployed = jobsResult.jobs.some(
        (job) =>
          job?.status === "completed" &&
          job.conclusion === "success" &&
          Array.isArray(job.steps) &&
          job.steps.some(
            (step) =>
              step?.name === deployStep &&
              step.status === "completed" &&
              step.conclusion === "success",
          ),
      );
      if (deployed) return { sha: titleMatch[1], updated };
      // If a run has multiple attempts and the latest attempt skipped deployment,
      // an earlier attempt may have deployed; fail safe rather than skipping past it.
      if (item.run_attempt !== 1) {
        return null;
      }
      // A successful scope check carries the prior deployment SHA forward so a
      // streak of unchanged inputs does not use up the job lookup budget.
      const baselines = jobsResult.jobs
        .filter(
          (job) => job.conclusion === "success" && Array.isArray(job.steps),
        )
        .flatMap((job) => job.steps)
        .filter(
          (step) =>
            step?.status === "completed" && step.conclusion === "success",
        )
        .map((step) => UNCHANGED_DEPLOYMENT.exec(step.name)?.[1])
        .filter(Boolean);
      if (baselines.length > 1) return null;
      if (baselines.length === 1) return { sha: baselines[0], updated };
    }
    return "none";
  };

  // Reading stops once the unread runs were created too long ago to have
  // been active after the run the answer came from.
  const readPage = workflowHistoryReader(workflowFile, api);
  for (let page = 1; page <= maxPages; page++) {
    const history = await readPage();
    if (!history) return null;
    const decision = await decide(history.runs);
    if (decision === null) return null;
    if (decision !== "none") {
      if (
        history.complete ||
        decision.updated > history.oldestCreated + RUN_ACTIVITY_WINDOW_MS
      )
        return decision.sha;
    } else if (history.complete) {
      return null;
    }
  }
  // A run outside the listing could have rerun after the newest listed success.
  return null;
}

function runReleaseSha(run) {
  const titled = TITLE_RELEASE_SHA.exec(run.display_title ?? "")?.[1];
  if (titled) return titled;
  // A dispatched run releases the main commit it started from.
  return run.event === "workflow_dispatch" && SHA.test(run.head_sha ?? "")
    ? run.head_sha
    : null;
}

// The text log of one workflow job. GitHub answers with a redirect to a
// short-lived download link; the token is not sent to that host.
export async function githubJobLog(jobId) {
  const path = `/repos/${REPOSITORY}/actions/jobs/${jobId}/logs`;
  if (!process.env.GH_TOKEN) {
    try {
      return execFileSync("gh", ["api", path], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
        killSignal: "SIGKILL",
      });
    } catch {
      return null;
    }
  }
  try {
    const response = await fetch(`https://api.github.com${path}`, {
      headers: {
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    const location = response.headers.get("location");
    if (response.status !== 302 || !location?.startsWith("https://"))
      return null;
    const download = await fetch(location, {
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    return download.ok ? await download.text() : null;
  } catch {
    return null;
  }
}

const LOGGED_RELEASE_SHA = /^\S+Z {2,}RELEASE_SHA: ([a-f0-9]{40})$/gm;
const LOGGED_CHECKOUT = /^\S+Z HEAD is now at ([a-f0-9]{7,40}) /gm;

/**
 * The commit a run titled without one released, read from its deploy job's
 * log: each step of that job lists the job's RELEASE_SHA, and the checkout
 * names the commit it checked out. Returns null unless they all agree.
 */
export function loggedReleaseSha(log) {
  if (typeof log !== "string") return null;
  const released = new Set(
    [...log.matchAll(LOGGED_RELEASE_SHA)].map((match) => match[1]),
  );
  const checkouts = [...log.matchAll(LOGGED_CHECKOUT)].map((match) => match[1]);
  if (released.size !== 1 || checkouts.length === 0) return null;
  const [sha] = released;
  return checkouts.every((prefix) => sha.startsWith(prefix)) ? sha : null;
}

const UNSTARTED_STATUSES = new Set([
  "queued",
  "waiting",
  "pending",
  "requested",
]);

/**
 * The commit of the newest release in a deploy workflow's history, for
 * checking every pull request a new release adds. A release is any attempt
 * whose deploy step succeeded, whatever the run concluded later; an attempt
 * whose unchanged-deployment baseline or previous-release step succeeded
 * carries that commit forward; earlier attempts of a rerun count too, including
 * the running workflow's own. Runs are read newest first, so a missed later
 * release only makes the commit older and the check wider. Returns
 * `{ sha: null }` when the history read holds no release or cannot be
 * trusted; callers refuse then.
 */
export async function previousReleaseSha(
  workflowFile,
  {
    deploySteps,
    currentRunId,
    currentRunAttempt = 1,
    maxJobLookups = 60,
    maxPages = 30,
    api = githubApi,
    jobLog = githubJobLog,
    anchor = PREVIOUS_RELEASE_STEP,
  } = {},
) {
  const previousRelease = anchorPattern(anchor);
  if (!WORKFLOW_FILE.test(workflowFile ?? ""))
    throw new Error("Invalid workflow filename.");
  if (
    !Array.isArray(deploySteps) ||
    deploySteps.length === 0 ||
    deploySteps.some((step) => typeof step !== "string" || !step.trim())
  )
    throw new Error("Deploy step names are required.");
  const expectedPath = `.github/workflows/${workflowFile}`;
  const current =
    currentRunId !== undefined && currentRunId !== null && currentRunId !== ""
      ? Number(currentRunId)
      : null;
  const currentAttempt = Number(currentRunAttempt);
  // The list is not filtered by branch: GitHub caps filtered lists at 1,000 runs.
  const path = `/repos/${REPOSITORY}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=${RUN_PAGE_SIZE}`;
  const seen = new Set();
  let expectedTotal;
  let jobLookups = 0;
  // The release an attempt made, null when it made none, or undefined when
  // the lookup budget is spent or the reply cannot be trusted.
  const attemptRelease = async (run, attempt, sha) => {
    if (jobLookups >= maxJobLookups) return undefined;
    jobLookups++;
    const jobsResult = await api(
      `/repos/${REPOSITORY}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`,
      "the previous release workflow jobs",
    );
    if (
      !Array.isArray(jobsResult?.jobs) ||
      (jobsResult.total_count !== undefined &&
        jobsResult.total_count !== jobsResult.jobs.length)
    )
      return undefined;
    const deployed = (job) =>
      Array.isArray(job?.steps) &&
      job.steps.some(
        (step) =>
          deploySteps.includes(step?.name) &&
          step.status === "completed" &&
          step.conclusion === "success",
      );
    const deployJobs = jobsResult.jobs.filter(deployed);
    if (deployJobs.length > 0) {
      if (sha !== null) return sha;
      // A run titled without its commit names it only in its deploy job's
      // log. An unreadable log moves the search to an older release, which
      // only widens the check.
      if (deployJobs.length !== 1 || !Number.isSafeInteger(deployJobs[0].id))
        return null;
      if (jobLookups >= maxJobLookups) return undefined;
      jobLookups++;
      return loggedReleaseSha(await jobLog(deployJobs[0].id));
    }
    const succeeded = jobsResult.jobs
      .filter((job) => Array.isArray(job?.steps))
      .flatMap((job) => job.steps)
      .filter(
        (step) => step?.status === "completed" && step.conclusion === "success",
      );
    const baselines = new Set(
      succeeded
        .map(
          (step) =>
            UNCHANGED_DEPLOYMENT.exec(step.name ?? "")?.[1] ??
            previousRelease.exec(step.name ?? "")?.[1],
        )
        .filter(Boolean),
    );
    if (baselines.size > 1) return undefined;
    return baselines.size === 1 ? [...baselines][0] : null;
  };
  for (let page = 1; page <= maxPages; page++) {
    const result = await api(
      `${path}&page=${page}`,
      "the previous release workflow runs",
    );
    const batch = result?.workflow_runs;
    const total = result?.total_count;
    if (!Array.isArray(batch) || batch.length > RUN_PAGE_SIZE)
      throw new Error("Malformed workflow runs response.");
    if (total !== undefined && (!Number.isSafeInteger(total) || total < 0))
      return { sha: null };
    if (page === 1) expectedTotal = total;
    else if (total !== expectedTotal) return { sha: null };
    for (const run of batch) {
      if (!Number.isSafeInteger(run?.id) || run.id <= 0 || seen.has(run.id))
        return { sha: null };
      seen.add(run.id);
      if (
        run.head_branch !== "main" ||
        run.path !== expectedPath ||
        run.repository?.full_name !== REPOSITORY ||
        run.head_repository?.full_name !== REPOSITORY
      )
        continue;
      // Runs from before release titles named their commit carry only the
      // workflow's name; their deploy job's log names the commit.
      const sha = runReleaseSha(run);
      if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1)
        return { sha: null };
      // The running attempt is the one being qualified; its earlier attempts count.
      let latest = run.run_attempt;
      if (run.id === current) {
        if (!Number.isSafeInteger(currentAttempt) || currentAttempt < 1)
          return { sha: null };
        latest = currentAttempt - 1;
      } else if (
        UNSTARTED_STATUSES.has(run.status) ||
        (run.status === "completed" && run.conclusion === "skipped")
      ) {
        // Only earlier attempts of an unstarted or skipped rerun can have run.
        latest = run.run_attempt - 1;
      }
      for (let attempt = latest; attempt >= 1; attempt--) {
        const found = await attemptRelease(run, attempt, sha);
        if (found === undefined) return { sha: null };
        if (found) return { sha: found };
      }
    }
    if (batch.length < RUN_PAGE_SIZE) return { sha: null };
  }
  return { sha: null };
}

/**
 * Confirms that `sha` was released by the deploy workflow: some attempt of a
 * main run for that commit completed one of the deploy steps. An operator
 * names it when the history is too long to search. Any confirmed release
 * that is an ancestor of the new one is a safe range start, since an older
 * start only widens the check. Returns the commit, or null when it cannot be
 * confirmed.
 */
export async function confirmedReleaseSha(
  workflowFile,
  { sha, deploySteps, currentRunId, maxJobLookups = 20, api = githubApi } = {},
) {
  if (!WORKFLOW_FILE.test(workflowFile ?? ""))
    throw new Error("Invalid workflow filename.");
  if (
    !Array.isArray(deploySteps) ||
    deploySteps.length === 0 ||
    deploySteps.some((step) => typeof step !== "string" || !step.trim())
  )
    throw new Error("Deploy step names are required.");
  if (!SHA.test(sha ?? "")) return null;
  const expectedPath = `.github/workflows/${workflowFile}`;
  const current =
    currentRunId !== undefined && currentRunId !== null && currentRunId !== ""
      ? Number(currentRunId)
      : null;
  const result = await api(
    `/repos/${REPOSITORY}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?head_sha=${sha}&per_page=${RUN_PAGE_SIZE}`,
    "the named release's workflow runs",
  );
  const runs = result?.workflow_runs;
  if (
    !Array.isArray(runs) ||
    runs.length > RUN_PAGE_SIZE ||
    !Number.isSafeInteger(result?.total_count) ||
    result.total_count !== runs.length
  )
    return null;
  let jobLookups = 0;
  for (const run of runs) {
    if (
      !Number.isSafeInteger(run?.id) ||
      run.id === current ||
      run.head_branch !== "main" ||
      run.path !== expectedPath ||
      run.repository?.full_name !== REPOSITORY ||
      run.head_repository?.full_name !== REPOSITORY ||
      runReleaseSha(run) !== sha ||
      !Number.isSafeInteger(run.run_attempt) ||
      run.run_attempt < 1
    )
      continue;
    for (let attempt = run.run_attempt; attempt >= 1; attempt--) {
      if (jobLookups >= maxJobLookups) return null;
      jobLookups++;
      const jobsResult = await api(
        `/repos/${REPOSITORY}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`,
        "the named release's workflow jobs",
      );
      if (!Array.isArray(jobsResult?.jobs)) return null;
      const released = jobsResult.jobs.some(
        (job) =>
          Array.isArray(job?.steps) &&
          job.steps.some(
            (step) =>
              deploySteps.includes(step?.name) &&
              step.status === "completed" &&
              step.conclusion === "success",
          ),
      );
      if (released) return sha;
    }
  }
  return null;
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--exit-code") {
      options.exitCode = true;
      continue;
    }
    if (
      ![
        "--app",
        "--base",
        "--head",
        "--previous-from",
        "--deploy-step",
        "--github-output",
      ].includes(arg) ||
      !argv[i + 1]
    ) {
      throw new Error(
        "Usage: node scripts/release-scope.mjs --app <name> --head <sha> (--base <sha> | --previous-from <workflow.yml> --deploy-step <name>) [--github-output <file>] [--exit-code]",
      );
    }
    options[arg] = argv[++i];
  }
  if (!options["--app"] || !options["--head"]) {
    throw new Error("Both --app and --head are required.");
  }
  if (Boolean(options["--base"]) === Boolean(options["--previous-from"])) {
    throw new Error("Specify exactly one of --base or --previous-from.");
  }
  if (options["--previous-from"] && !options["--deploy-step"]) {
    throw new Error("--deploy-step is required with --previous-from.");
  }
  return options;
}

const PREVIOUS_USAGE =
  "Usage: node scripts/release-scope.mjs --previous-release-from <workflow.yml> --deploy-step <name> [--deploy-step <name>...] (--github-output <file> | --out <file>) [--anchor <step label>] [--named-release <full-sha or empty>]";

// Writes `sha=<previous release>` to the step outputs, or the bare commit to
// a private file, or fails when the history cannot name one.
async function previousReleaseMain(argv) {
  const steps = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [name, value] = [argv[i], argv[i + 1]];
    // An empty named release means none was named.
    if (name === "--named-release" && value === "" && !("named" in options)) {
      options.named = "";
      continue;
    }
    if (typeof value !== "string" || !value) throw new Error(PREVIOUS_USAGE);
    if (name === "--named-release" && !("named" in options)) {
      if (!SHA.test(value)) throw new Error(PREVIOUS_USAGE);
      options.named = value;
    } else if (name === "--deploy-step") steps.push(value);
    else if (
      [
        "--previous-release-from",
        "--github-output",
        "--out",
        "--anchor",
      ].includes(name) &&
      options[name] === undefined
    )
      options[name] = value;
    else throw new Error(PREVIOUS_USAGE);
  }
  if (
    !options["--previous-release-from"] ||
    Boolean(options["--github-output"]) === Boolean(options["--out"]) ||
    steps.length === 0
  )
    throw new Error(PREVIOUS_USAGE);
  const sha = options.named
    ? await confirmedReleaseSha(options["--previous-release-from"], {
        sha: options.named,
        deploySteps: steps,
        currentRunId: process.env.GITHUB_RUN_ID,
      })
    : (
        await previousReleaseSha(options["--previous-release-from"], {
          deploySteps: steps,
          ...(options["--anchor"] ? { anchor: options["--anchor"] } : {}),
          currentRunId: process.env.GITHUB_RUN_ID,
          currentRunAttempt: process.env.GITHUB_RUN_ATTEMPT ?? 1,
        })
      ).sha;
  if (!SHA.test(sha ?? ""))
    throw new Error(
      options.named
        ? "The named previous release has no successful deploy in the workflow history."
        : "The previous release could not be found in the workflow history, so the pull requests this release adds cannot be checked. Name the newest release's commit to continue.",
    );
  // Write the commit as the checkout resolves it, so only a commit in this
  // repository's history reaches the step outputs.
  let verified = "";
  try {
    verified = execFileSync(
      "git",
      ["rev-parse", "--verify", `${sha}^{commit}`],
      {
        cwd: DEFAULT_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
  } catch {
    verified = "";
  }
  if (verified !== sha)
    throw new Error(
      "The previous release commit is missing from the checkout.",
    );
  if (options["--out"])
    writeFileSync(options["--out"], `${verified}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  else appendFileSync(options["--github-output"], `sha=${verified}\n`);
  console.log(JSON.stringify({ previousRelease: verified }));
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--previous-release-from"))
    return previousReleaseMain(argv);
  const options = parseArgs(argv);
  let base = options["--base"] ?? null;
  if (options["--previous-from"]) {
    try {
      base = await previousWorkflowSha(options["--previous-from"], {
        deployStep: options["--deploy-step"],
        currentRunId: process.env.GITHUB_RUN_ID,
        currentRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
      });
    } catch {
      base = null;
    }
  }
  const result = isAppAffected(options["--app"], base, options["--head"]);
  console.log(JSON.stringify(result));
  if (options["--github-output"]) {
    const verifiedBase =
      !result.affected && SHA.test(result.base ?? "")
        ? execFileSync(
            "git",
            ["rev-parse", "--verify", `${result.base}^{commit}`],
            {
              cwd: DEFAULT_ROOT,
              encoding: "utf8",
            },
          ).trim()
        : "";
    if (!result.affected && verifiedBase !== result.base)
      throw new Error("The deployed commit is missing from the checkout.");
    appendFileSync(
      options["--github-output"],
      `affected=${result.affected ? "true" : "false"}\n` +
        `base_sha=${verifiedBase}\n` +
        `reason=${result.reason}\n`,
    );
  }
  if (options.exitCode) process.exitCode = result.affected ? 1 : 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
