import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubApi } from "./require-release-checks.mjs";

const REPOSITORY = "bentbrain/bent-mono";
const SHA = /^[a-f0-9]{40}$/;
const WORKFLOW_FILE = /^[a-z0-9][a-z0-9-]*\.yml$/;
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const IGNORED_ROOT_FILES = new Set([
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
    const matchedFiles = files.filter((file) =>
      fileAffectsApp(file, { app, inputDirs }),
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
const DEFAULT_MAX_JOB_LOOKUPS = 20;
const RUN_PAGE_SIZE = 100;
const MAX_RUN_PAGES = 10;

function runTime(value) {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

async function readWorkflowHistory(workflowFile, api) {
  const path = `/repos/${REPOSITORY}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?branch=main&per_page=${RUN_PAGE_SIZE}`;
  const runs = [];
  const seen = new Set();
  let oldestCreated = Number.POSITIVE_INFINITY;
  let expectedTotal;
  for (let page = 1; page <= MAX_RUN_PAGES; page++) {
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
    if (batch.length < RUN_PAGE_SIZE) {
      if (total !== undefined && total !== runs.length) return null;
      return runs;
    }
    if (total === runs.length && page < MAX_RUN_PAGES) {
      return runs;
    }
  }
  // A run outside the listing could have rerun after the newest listed success.
  return null;
}

export async function previousWorkflowSha(
  workflowFile,
  {
    deployStep,
    currentRunId,
    currentRunAttempt = 1,
    maxJobLookups = DEFAULT_MAX_JOB_LOOKUPS,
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
  const history = await readWorkflowHistory(workflowFile, api);
  if (!history) return null;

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

  let jobLookups = 0;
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
    if (jobLookups >= maxJobLookups) {
      // Preserve API budget and timeout headroom by refreshing once.
      return null;
    }
    jobLookups++;
    const jobsResult = await api(
      `/repos/${REPOSITORY}/actions/runs/${item.id}/attempts/${item.run_attempt}/jobs?per_page=100`,
      "the previous deploy workflow jobs",
    );
    if (!Array.isArray(jobsResult?.jobs))
      throw new Error("Malformed workflow jobs response.");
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
    if (deployed) return titleMatch[1];
    // If a run has multiple attempts and the latest attempt skipped deployment,
    // an earlier attempt may have deployed; fail safe rather than skipping past it.
    if (item.run_attempt !== 1) {
      return null;
    }
    // A successful scope check carries the prior deployment SHA forward so a
    // streak of unchanged inputs does not use up the job lookup budget.
    const baselines = jobsResult.jobs
      .filter((job) => job.conclusion === "success" && Array.isArray(job.steps))
      .flatMap((job) => job.steps)
      .filter(
        (step) => step?.status === "completed" && step.conclusion === "success",
      )
      .map((step) => UNCHANGED_DEPLOYMENT.exec(step.name)?.[1])
      .filter(Boolean);
    if (baselines.length > 1) return null;
    if (baselines.length === 1) return baselines[0];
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

async function main() {
  const options = parseArgs(process.argv.slice(2));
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
