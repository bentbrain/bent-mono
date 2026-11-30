import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY = "bentbrain/bent-mono";
const WORKFLOW = ".github/workflows/quality.yml";
const SHA = /^[a-f0-9]{40}$/;
const JOBS = [
  "lint",
  "typecheck",
  "test",
  "knip",
  "build",
  "test:integration",
  "browser",
  "public-source",
  "secret-scan",
  "dependencies",
  "CodeQL",
  "fitness-ios",
  "fitness-ios-native",
  "Release qualification",
];
class QualificationError extends Error {}
const fail = (message) => {
  throw new QualificationError(message);
};
// Each request has a fixed label; messages name only the label, never a path built from GitHub's data.
const parseReply = (text, label) => {
  try {
    return JSON.parse(text);
  } catch {
    return fail(`GitHub returned an unreadable response for ${label}.`);
  }
};
const isId = (value) => Number.isSafeInteger(value) && value > 0;

export function validateReleaseEvent(env, event, sha) {
  if (!SHA.test(sha)) fail("Release source must be a full commit SHA.");
  if (env.GITHUB_REPOSITORY && env.GITHUB_REPOSITORY !== REPOSITORY)
    fail("Unexpected release repository.");
  if (env.GITHUB_ACTIONS !== "true") return;
  if (
    env.GITHUB_REPOSITORY !== REPOSITORY ||
    env.GITHUB_REF !== "refs/heads/main"
  )
    fail("Releases require the canonical main branch.");
  if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    if (env.GITHUB_SHA !== sha || !["main", env.GITHUB_REF].includes(event.ref))
      fail("Dispatch must release its exact main commit.");
  } else if (env.GITHUB_EVENT_NAME === "workflow_run") {
    const run = event.workflow_run;
    if (
      run?.head_sha !== sha ||
      run.head_branch !== "main" ||
      run.event !== "push" ||
      run.path !== WORKFLOW ||
      run.conclusion !== "success" ||
      run.head_repository?.full_name !== REPOSITORY
    ) {
      fail("Release trigger is not a successful canonical main Quality run.");
    }
  } else {
    fail("Unsupported production release event.");
  }
}

async function pages(api, path, field, label) {
  const items = [];
  for (let page = 1; page <= 100; page++) {
    const result = await api(
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
      label,
    );
    const batch = field ? result[field] : result;
    if (!Array.isArray(batch))
      fail("Malformed release qualification API response.");
    items.push(...batch);
    if (batch.length < 100) return items;
  }
  fail("Release qualification pagination limit exceeded.");
}

// The newest run of the workflow for the exact commit, branch and allowed events in the canonical repository.
async function latestRun(api, workflow, { sha, branch, events, path, label }) {
  const query = `branch=${encodeURIComponent(branch)}${events.length === 1 ? `&event=${events[0]}` : ""}&head_sha=${sha}`;
  const runs = await pages(
    api,
    `/repos/${REPOSITORY}/actions/workflows/${workflow.id}/runs?${query}`,
    "workflow_runs",
    `the ${label} runs`,
  );
  const candidates = runs.filter(
    (run) =>
      run.head_sha === sha &&
      run.head_branch === branch &&
      events.includes(run.event) &&
      run.path === path &&
      run.workflow_id === workflow.id &&
      run.repository?.full_name === REPOSITORY &&
      run.head_repository?.full_name === REPOSITORY,
  );
  if (candidates.some((run) => !isId(run.id)))
    fail(`GitHub returned a malformed ${label} run ID.`);
  candidates.sort((a, b) => b.id - a.id);
  return candidates[0];
}

const passed = (run) =>
  run?.status === "completed" && run.conclusion === "success";

// The selected run is still the newest eligible run, on the same attempt, and still passed.
async function requireStillLatest(api, workflow, selector, selected) {
  const direct = await api(
    `/repos/${REPOSITORY}/actions/runs/${selected.id}`,
    `the ${selector.label} run`,
  );
  const latest = await latestRun(api, workflow, selector);
  if (
    direct.run_attempt !== selected.run_attempt ||
    !passed(direct) ||
    latest?.id !== selected.id ||
    latest.run_attempt !== selected.run_attempt ||
    !passed(latest)
  )
    fail("Release qualification changed during inspection.");
}

async function qualityWorkflow(api) {
  const workflow = await api(
    `/repos/${REPOSITORY}/actions/workflows/quality.yml`,
    "the Quality workflow",
  );
  if (workflow.path !== WORKFLOW || workflow.state !== "active")
    fail("Canonical Quality workflow is unavailable.");
  if (!isId(workflow.id))
    fail("GitHub returned a malformed Quality workflow ID.");
  return workflow;
}

const qualitySelector = ({ sha, branch, event }) => ({
  sha,
  branch,
  events: [event],
  path: WORKFLOW,
  label: "Quality",
});

export async function requireQualityChecks(
  { sha, branch, event },
  api,
  workflow,
) {
  if (
    !SHA.test(sha) ||
    typeof branch !== "string" ||
    !branch ||
    !["push", "pull_request"].includes(event)
  ) {
    fail(
      "Quality admission requires an exact source, branch and supported event.",
    );
  }
  const prefix = `/repos/${REPOSITORY}`;
  workflow ??= await qualityWorkflow(api);
  const run = await latestRun(
    api,
    workflow,
    qualitySelector({ sha, branch, event }),
  );
  if (!passed(run) || !isId(run.run_attempt))
    fail("The latest canonical Quality run has not passed.");
  const jobs = await pages(
    api,
    `${prefix}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
    "jobs",
    "the Quality run's jobs",
  );
  for (const name of JOBS) {
    const matches = jobs.filter((job) => job.name === name);
    if (
      matches.length !== 1 ||
      matches[0].head_sha !== sha ||
      matches[0].status !== "completed" ||
      matches[0].conclusion !== "success"
    ) {
      fail(
        `Required Quality job is missing, ambiguous or unsuccessful: ${name}`,
      );
    }
  }
  return run;
}

// Pull requests that change application, server, shared package or release
// code need an independent review. CI-only and documentation-only pull
// requests merge on their checks alone.
// Root files that production installs, builds or runs count as release code.
const REVIEWED = [
  /^apps\//,
  /^packages\//,
  /^products\//,
  /^scripts\/[^/]*release[^/]*$/,
  /^scripts\/require-no-pending-migrations\.mjs$/,
  /^scripts\/vercel-[^/]+$/,
  /^\.github\/workflows\/deploy-[^/]+$/,
  /^\.github\/actions\//,
  /^package\.json$/,
  /^bun\.lock$/,
  /^bunfig\.toml$/,
  /^deployments\.json$/,
  /^AGENTS\.md$/,
  /^release-reviews\.json$/,
];
// GitHub lists at most 3000 files for a pull request; a longer list is treated as reviewed code.
const FILE_LIMIT = 3000;

export function needsReview(files) {
  // An empty or truncated list says nothing about what changed, so it counts as reviewed code.
  if (!Array.isArray(files) || files.length === 0 || files.length >= FILE_LIMIT)
    return true;
  return files.some((file) => {
    if (typeof file?.filename !== "string" || !file.filename)
      fail("GitHub returned a malformed pull request file.");
    if (
      file.status === "renamed" &&
      (typeof file.previous_filename !== "string" || !file.previous_filename)
    )
      return true;
    const names = [
      file.filename,
      ...(typeof file.previous_filename === "string"
        ? [file.previous_filename]
        : []),
    ];
    return names.some((name) => REVIEWED.some((pattern) => pattern.test(name)));
  });
}

const LACKS_REVIEW =
  "The pull request lacks its exact-head independent review evidence.";

// The reason a merged pull request's head does not meet the review rule, or
// nothing when it does. Malformed or failed GitHub replies still stop at once.
// Without an exact-head review, `afterMerge` may accept a PR whose review
// happened after merging, as `release-reviews.json` records.
async function reviewProblem({ sha, pullRequest }, api, afterMerge) {
  if (!isId(pullRequest))
    fail("GitHub returned a malformed pull request number.");
  const prefix = `/repos/${REPOSITORY}`;
  const files = await pages(
    api,
    `${prefix}/pulls/${pullRequest}/files`,
    undefined,
    "the pull request files",
  );
  const checks = await pages(
    api,
    `${prefix}/commits/${sha}/check-runs?filter=latest`,
    "check_runs",
    "the check runs",
  );
  const security = checks.filter(
    (check) =>
      check.name === "CodeQL" && check.app?.slug === "github-advanced-security",
  );
  if (
    security.length !== 1 ||
    security[0].head_sha !== sha ||
    security[0].status !== "completed" ||
    security[0].conclusion !== "success"
  )
    return "Native CodeQL security analysis has not passed for the reviewed PR head.";
  if (!needsReview(files)) return undefined;
  const statuses = await pages(
    api,
    `${prefix}/commits/${sha}/statuses`,
    undefined,
    "the commit statuses",
  );
  const review = statuses.find(
    (status) => status.context === "Independent review",
  );
  if (
    !review ||
    review.state !== "success" ||
    !review.target_url?.startsWith(
      `https://github.com/${REPOSITORY}/pull/${pullRequest}#`,
    )
  )
    return afterMerge ? afterMerge(pullRequest, sha) : LACKS_REVIEW;
  return undefined;
}

const REVIEW_RECORD = "release-reviews.json";
const malformedRecord = () =>
  fail(`${REVIEW_RECORD} at the release commit is malformed.`);

// The after-merge reviews recorded at the release commit, by PR number.
async function reviewRecord(sha, api) {
  const reply = await api(
    `/repos/${REPOSITORY}/contents/${REVIEW_RECORD}?ref=${sha}`,
    "the release review record",
  );
  if (
    reply?.type !== "file" ||
    reply.encoding !== "base64" ||
    typeof reply.content !== "string"
  )
    malformedRecord();
  let record;
  try {
    record = JSON.parse(Buffer.from(reply.content, "base64").toString("utf8"));
  } catch {
    malformedRecord();
  }
  if (!Array.isArray(record?.reviews)) malformedRecord();
  const entries = new Map();
  for (const entry of record.reviews) {
    if (
      !isId(entry?.pullRequest) ||
      entries.has(entry.pullRequest) ||
      typeof entry.head !== "string" ||
      !SHA.test(entry.head) ||
      (entry.review !== null && typeof entry.review !== "string") ||
      !Array.isArray(entry.findings) ||
      entry.findings.length === 0 ||
      entry.findings.some(
        (finding) =>
          typeof finding?.summary !== "string" ||
          !finding.summary.trim() ||
          (finding.fixedBy !== null && !isId(finding.fixedBy)),
      )
    )
      malformedRecord();
    entries.set(entry.pullRequest, entry);
  }
  return entries;
}

// Why a PR named as a fix does not count: it must be merged into canonical
// main, included in the release commit, and meet the review rule itself.
async function fixProblem(number, sha, api) {
  const pr = await api(
    `/repos/${REPOSITORY}/pulls/${number}`,
    "the fix pull request",
  );
  if (
    pr?.number !== number ||
    !pr.merged_at ||
    pr.base?.ref !== "main" ||
    pr.base.repo?.full_name !== REPOSITORY ||
    typeof pr.merge_commit_sha !== "string" ||
    !SHA.test(pr.merge_commit_sha) ||
    typeof pr.head?.sha !== "string" ||
    !SHA.test(pr.head.sha)
  )
    return "The pull request is not merged into canonical main.";
  if (pr.merge_commit_sha !== sha) {
    const comparison = await api(
      `/repos/${REPOSITORY}/compare/${pr.merge_commit_sha}...${sha}?per_page=1`,
      "the fix pull request's place in main",
    );
    if (
      comparison?.status !== "ahead" ||
      comparison.merge_base_commit?.sha !== pr.merge_commit_sha
    )
      return "The release commit does not include the pull request.";
  }
  return reviewProblem({ sha: pr.head.sha, pullRequest: number }, api);
}

/**
 * Accepts a merged PR without an exact-head review when `release-reviews.json`
 * at the release commit records its after-merge review: the same head, a link
 * to the review on the PR, and a fix for every finding. Each fix PR must be
 * merged into main, included in the release, and reviewed itself.
 */
function afterMergeReviews(sha, api) {
  let record;
  const fixes = new Map();
  return async (pullRequest, head) => {
    record ??= await reviewRecord(sha, api);
    const entry = record.get(pullRequest);
    if (!entry) return LACKS_REVIEW;
    if (entry.head !== head)
      return `${REVIEW_RECORD} records head ${short(entry.head)} for this pull request, not its merged head ${short(head)}.`;
    if (
      typeof entry.review !== "string" ||
      !entry.review.startsWith(
        `https://github.com/${REPOSITORY}/pull/${pullRequest}#`,
      )
    )
      return `${LACKS_REVIEW.slice(0, -1)}, and ${REVIEW_RECORD} has no link to its after-merge review on the pull request.`;
    const open = entry.findings.filter((finding) => finding.fixedBy === null);
    if (open.length)
      return `${REVIEW_RECORD} lists ${open.length} unresolved after-merge review finding${open.length === 1 ? "" : "s"} for this pull request.`;
    for (const number of new Set(entry.findings.map((f) => f.fixedBy))) {
      if (!fixes.has(number))
        fixes.set(number, await fixProblem(number, sha, api));
      const problem = fixes.get(number);
      if (problem) return `Fix PR #${number}: ${problem}`;
    }
    return undefined;
  };
}

// Pull requests that GitHub lists for `commit` and that merged it into
// canonical main as their squash commit. A PR from a fork counts, even when
// GitHub no longer lists the fork; its checks are read from its head commit.
const mergedAs = (pulls, commit) =>
  pulls.filter(
    (pr) =>
      pr.merged_at &&
      pr.merge_commit_sha === commit &&
      pr.base?.ref === "main" &&
      pr.base.repo?.full_name === REPOSITORY &&
      typeof pr.head?.sha === "string" &&
      SHA.test(pr.head.sha),
  );

const short = (commit) => commit.slice(0, 12);

// Each deploy workflow's job and the step that changes production. A run
// counts as a release only when that step succeeded.
export const RELEASE_STEPS = {
  "deploy-fitness-ios.yml": {
    job: "release",
    step: "Submit the build to TestFlight",
  },
  "deploy-jp.yml": {
    job: "deploy",
    step: "Deploy without replacing provisioned runtime secrets",
  },
  "deploy-toolbar.yml": {
    job: "deploy",
    step: "Release retained frontend and API Worker",
  },
};

// When a run attempt's release step succeeded, or undefined. The jobs come
// from that attempt alone, so a later failed rerun cannot hide the release.
async function attemptRelease(api, file, target, run, attempt) {
  const jobs = await pages(
    api,
    `/repos/${REPOSITORY}/actions/runs/${run.id}/attempts/${attempt}/jobs`,
    "jobs",
    `the ${file} run's jobs`,
  );
  let released;
  for (const job of jobs) {
    if (
      job?.name !== target.job ||
      job.run_id !== run.id ||
      job.run_attempt !== attempt ||
      !Array.isArray(job.steps)
    )
      continue;
    for (const step of job.steps) {
      if (step?.name !== target.step || step.conclusion !== "success") continue;
      const at = Date.parse(step.completed_at);
      if (!Number.isFinite(at))
        fail(`GitHub returned a malformed ${file} release step.`);
      released = Math.max(released ?? at, at);
    }
  }
  return released;
}

/**
 * The commit a deploy workflow last put in production: the main run attempt
 * whose release step succeeded most recently. Each attempt is read on its
 * own, whatever the run's final result.
 */
export async function previousWorkflowRelease(file, api) {
  const target = Object.hasOwn(RELEASE_STEPS, file)
    ? RELEASE_STEPS[file]
    : fail("Unsupported release workflow.");
  let latest;
  for (let page = 1; page <= 10; page++) {
    const result = await api(
      `/repos/${REPOSITORY}/actions/workflows/${file}/runs?branch=main&per_page=100&page=${page}`,
      `the ${file} runs`,
    );
    const runs = result?.workflow_runs;
    if (!Array.isArray(runs))
      fail("Malformed release qualification API response.");
    for (const run of runs) {
      if (
        run?.head_branch !== "main" ||
        run.path !== `.github/workflows/${file}` ||
        run.repository?.full_name !== REPOSITORY ||
        run.head_repository?.full_name !== REPOSITORY
      )
        continue;
      const updated = Date.parse(run.updated_at);
      if (
        !isId(run.id) ||
        !isId(run.run_attempt) ||
        !SHA.test(run.head_sha) ||
        !Number.isFinite(updated)
      )
        fail(`GitHub returned a malformed ${file} run.`);
      // A run last active before the latest release found cannot have released after it.
      if (latest && updated <= latest.at) continue;
      for (let attempt = run.run_attempt; attempt >= 1; attempt--) {
        const at = await attemptRelease(api, file, target, run, attempt);
        if (at === undefined) continue;
        if (!latest || at > latest.at) latest = { at, sha: run.head_sha };
        break;
      }
    }
    if (runs.length < 100) break;
  }
  return (
    latest?.sha ??
    fail(
      `No earlier ${file} run released to production, so the commits in this release can't be checked.`,
    )
  );
}

// Every commit after `previous` up to and including `sha`, oldest first.
// Releasing the production commit again checks that commit alone.
async function releaseRange(previous, sha, api) {
  if (previous === sha) return [sha];
  const notAncestor = `Previous release commit ${short(previous)} is not an ancestor of release commit ${short(sha)}, so the commits in this release can't be checked.`;
  const commits = [];
  let total;
  for (let page = 1; page <= 100; page++) {
    let result;
    try {
      result = await api(
        `/repos/${REPOSITORY}/compare/${previous}...${sha}?per_page=100&page=${page}`,
        "the release range",
      );
    } catch (error) {
      // An unknown commit is the usual reason, as after a force-push.
      if (page === 1 && error instanceof QualificationError)
        fail(
          `GitHub could not compare previous release commit ${short(previous)} with release commit ${short(sha)}, so the commits in this release can't be checked.`,
        );
      throw error;
    }
    if (page === 1) {
      if (
        result?.status !== "ahead" ||
        result.merge_base_commit?.sha !== previous
      )
        fail(notAncestor);
      total = result.total_commits;
      if (!Number.isSafeInteger(total) || total < 1)
        fail("GitHub returned a malformed release range.");
    }
    const batch = result?.commits;
    if (!Array.isArray(batch))
      fail("Malformed release qualification API response.");
    commits.push(...batch.map((commit) => commit?.sha));
    if (batch.length < 100) break;
  }
  if (
    commits.length !== total ||
    commits.some((commit) => typeof commit !== "string" || !SHA.test(commit)) ||
    new Set(commits).size !== commits.length ||
    commits.at(-1) !== sha
  )
    fail("GitHub returned an incomplete release range.");
  return commits;
}

/**
 * Every pull request merged after `previous`, up to and including the release
 * commit, must meet the review rule, and so must every commit pushed to main
 * without one. The release commit is classified like the others. A first
 * release has no previous commit and checks only `release`, the PR merged as
 * the release commit. Returns the pull request numbers in merge order, and
 * the one merged as the release commit, or null for a push.
 */
async function requireReviewedRange({ sha, previous, release }, api) {
  const prefix = `/repos/${REPOSITORY}`;
  const commits =
    previous === null ? [] : await releaseRange(previous, sha, api);
  const pullRequests = new Map();
  const problems = [];
  let pullRequest = null;
  if (release) {
    pullRequests.set(release.number, release.head.sha);
    pullRequest = release.number;
  }
  for (const commit of commits) {
    const pulls = await pages(
      api,
      `${prefix}/commits/${commit}/pulls`,
      undefined,
      "the pull requests",
    );
    const merged = mergedAs(pulls, commit);
    if (merged.length > 1) {
      problems.push(
        `Commit ${short(commit)}: GitHub lists more than one pull request merged as this commit.`,
      );
    } else if (merged.length === 1) {
      if (!isId(merged[0].number))
        fail("GitHub returned a malformed pull request number.");
      pullRequests.set(merged[0].number, merged[0].head.sha);
      if (commit === sha) pullRequest = merged[0].number;
    } else {
      const files = await pages(
        api,
        `${prefix}/commits/${commit}`,
        "files",
        "the commit files",
      );
      if (needsReview(files))
        problems.push(
          `Commit ${short(commit)}: The commit reached main without a merged pull request, and its changes need independent review.`,
        );
    }
  }
  const afterMerge = afterMergeReviews(sha, api);
  for (const [number, head] of pullRequests) {
    const problem = await reviewProblem(
      { sha: head, pullRequest: number },
      api,
      afterMerge,
    );
    if (problem) problems.push(`PR #${number}: ${problem}`);
  }
  if (problems.length)
    fail(
      [
        previous === null
          ? "The first release includes changes that have not met the review rule:"
          : `The release includes changes that have not met the review rule since previous release commit ${short(previous)}:`,
        ...problems.map((problem) => `- ${problem}`),
      ].join("\n"),
    );
  return { pullRequests: [...pullRequests.keys()], pullRequest };
}

/**
 * Qualifies `sha` for release. `previous` is the commit production currently
 * runs; every pull request and commit after it must meet the review rule.
 * A first release, with nothing in production, passes `firstRelease: true`
 * and no previous commit, and checks only the PR merged as `sha`.
 */
export async function requireReleaseChecks(
  sha,
  api,
  { previous, firstRelease = false } = {},
) {
  if (!SHA.test(sha)) fail("Release source must be a full commit SHA.");
  if (typeof firstRelease !== "boolean")
    fail("The first-release flag must be true or false.");
  if (firstRelease) {
    if (previous !== undefined && previous !== null)
      fail("A first release must have no production commit.");
    previous = null;
  } else if (previous === undefined || previous === null)
    fail(
      "The previous release commit is unknown, so the commits in this release can't be checked.",
    );
  else if (typeof previous !== "string" || !SHA.test(previous))
    fail("The previous release commit must be a full commit SHA.");
  const prefix = `/repos/${REPOSITORY}`;
  const main = await api(`${prefix}/git/ref/heads/main`, "the main branch");
  if (main.object?.sha !== sha)
    fail("Release source is no longer current main.");
  const workflow = await qualityWorkflow(api);
  const run = await requireQualityChecks(
    { sha, branch: "main", event: "push" },
    api,
    workflow,
  );
  // A first release must come from a merged PR. Otherwise the release
  // commit is checked with the rest of the range, where a push that changes
  // only exempt files needs no PR.
  let release;
  if (previous === null) {
    const pulls = await pages(
      api,
      `${prefix}/commits/${sha}/pulls`,
      undefined,
      "the pull requests",
    );
    const merged = mergedAs(pulls, sha);
    if (merged.length !== 1)
      fail(
        "A first release must be a reviewed pull request merged into canonical main.",
      );
    if (!isId(merged[0].number))
      fail("GitHub returned a malformed pull request number.");
    release = merged[0];
  }
  // GitHub publishes its native code-scanning check on PR heads, not on the
  // squash-main commit. Main must pass the complete raw-SARIF Quality gate;
  // each merged PR in the release must also have passed the native security
  // check, and its review when its changes need one.
  const { pullRequests, pullRequest } = await requireReviewedRange(
    { sha, previous, release },
    api,
  );
  // A rerun, a newer run for the commit or a new merge during qualification must not release stale evidence.
  await requireStillLatest(
    api,
    workflow,
    qualitySelector({ sha, branch: "main", event: "push" }),
    run,
  );
  const finalMain = await api(
    `${prefix}/git/ref/heads/main`,
    "the main branch",
  );
  if (finalMain.object?.sha !== sha)
    fail("Release qualification changed during inspection.");
  return {
    sha,
    qualityRunId: run.id,
    qualityAttempt: run.run_attempt,
    pullRequest,
    previous,
    pullRequests,
  };
}

export async function githubApi(path, label = "a GitHub endpoint") {
  if (!process.env.GH_TOKEN) {
    if (process.env.GITHUB_ACTIONS === "true")
      fail("GH_TOKEN is required for CI release qualification.");
    let text;
    try {
      // The CLI's own diagnostics are captured and discarded, since they can quote GitHub's reply.
      text = execFileSync("gh", ["api", path], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
        killSignal: "SIGKILL",
      });
    } catch (error) {
      fail(
        `GitHub CLI request for ${label} failed${Number.isSafeInteger(error?.status) ? ` (exit ${error.status})` : ""}.`,
      );
    }
    return parseReply(text, label);
  }
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    fail(
      `Release qualification API failed with HTTP ${response.status} for ${label}.`,
    );
  return parseReply(await response.text(), label);
}

const USAGE =
  "Usage: node scripts/require-release-checks.mjs --sha <full-sha> (--previous <full-sha> | --previous-from <deploy-workflow-file>)";

/**
 * The commit from `--sha <full-sha>`, and the commit production runs now:
 * either `--previous <full-sha>`, or `--previous-from <file>`, which reads it
 * from that deploy workflow's newest successful release. Each is given once.
 */
export function releaseArguments(args) {
  if (args.length !== 4 || args[0] !== "--sha") fail(USAGE);
  const [, sha, option, value] = args;
  if (option === "--previous") return { sha, previous: value };
  if (option === "--previous-from") return { sha, previousFrom: value };
  return fail(USAGE);
}

async function main() {
  const { sha, previous, previousFrom } = releaseArguments(
    process.argv.slice(2),
  );
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  if (
    head !== sha ||
    execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
      encoding: "utf8",
    }).trim()
  ) {
    fail("Release checkout must be clean and match the exact source commit.");
  }
  const event =
    process.env.GITHUB_ACTIONS === "true"
      ? JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"))
      : {};
  validateReleaseEvent(process.env, event, sha);
  console.log(
    JSON.stringify(
      await requireReleaseChecks(sha, githubApi, {
        previous: previousFrom
          ? await previousWorkflowRelease(previousFrom, githubApi)
          : previous,
      }),
    ),
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  // Only this script's own messages are shown, never a stack or another error's text.
  await main().catch((error) => {
    console.error(
      error instanceof QualificationError
        ? error.message
        : "Release qualification failed unexpectedly.",
    );
    process.exitCode = 1;
  });
}
