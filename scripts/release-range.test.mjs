import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  appInputDirectories,
  confirmedReleaseSha,
  fileAffectsApp,
  loadApplications,
  loggedReleaseSha,
  previousReleaseSha,
} from "./release-scope.mjs";
import {
  rangeCommitNeedsReview,
  releaseArguments,
  requireReleaseRange,
  requireSameQualification,
} from "./require-release-checks.mjs";

const repo = "bentbrain/bent-mono";
const previous = "0".repeat(39) + "1";
const appCommit = "1".repeat(40);
const docsCommit = "2".repeat(40);
const otherAppCommit = "3".repeat(40);
const sha = "4".repeat(40);
const heads = {
  [appCommit]: "a".repeat(40),
  [otherAppCommit]: "c".repeat(40),
  [sha]: "d".repeat(40),
};
const numbers = {
  [appCommit]: 10,
  [docsCommit]: 11,
  [otherAppCommit]: 12,
  [sha]: 13,
};

// A main history of squash merges: previous, then an unreviewed Fitness pull
// request, a docs-only one, a Trackmap one and the release commit.
function history({ files = {}, ancestor = true } = {}) {
  const changed = {
    [appCommit]: ["apps/fitness/src/app.tsx"],
    [docsCommit]: ["README.md"],
    [otherAppCommit]: ["apps/trackmap/src/map.tsx"],
    [sha]: ["docs/release-notes.md"],
    ...files,
  };
  return (args) => {
    if (args[0] === "merge-base") {
      if (!ancestor) throw new Error("not an ancestor");
      return "";
    }
    if (args[0] === "rev-list") {
      assert.deepEqual(args, [
        "rev-list",
        "--first-parent",
        "--reverse",
        `${previous}..${sha}`,
      ]);
      return `${appCommit}\n${docsCommit}\n${otherAppCommit}\n${sha}\n`;
    }
    if (args[0] === "diff") {
      const commit = args.at(-1);
      assert.equal(args.at(-2), `${commit}^1`);
      return changed[commit].map((name) => `${name}\0`).join("");
    }
    throw new Error(`Unexpected git ${args.join(" ")}`);
  };
}

function github({ reviewed = [], codeql = true, pulls = {} } = {}) {
  const paths = [];
  const api = async (path) => {
    paths.push(path);
    const commit = /\/commits\/([0-9a-f]{40})\/pulls\?/.exec(path)?.[1];
    if (commit) {
      if (pulls[commit]) return pulls[commit];
      return [
        {
          number: numbers[commit],
          merged_at: "2026-12-01T00:00:00Z",
          merge_commit_sha: commit,
          base: { ref: "main", repo: { full_name: repo } },
          head: { sha: heads[commit], repo: { full_name: repo } },
        },
      ];
    }
    const head = /\/commits\/([0-9a-f]{40})\/(check-runs|statuses)\?/.exec(
      path,
    );
    if (head?.[2] === "check-runs")
      return {
        check_runs: [
          {
            name: "CodeQL",
            app: { slug: "github-advanced-security" },
            head_sha: head[1],
            status: "completed",
            conclusion: codeql ? "success" : "failure",
          },
        ],
      };
    if (head?.[2] === "statuses") {
      const pr = Object.entries(heads).find(([, value]) => value === head[1]);
      return reviewed.includes(head[1])
        ? [
            {
              context: "Independent review",
              state: "success",
              target_url: `https://github.com/${repo}/pull/${numbers[pr[0]]}#issuecomment-1`,
            },
          ]
        : [];
    }
    throw new Error(`Unexpected path ${path}`);
  };
  return { api, paths };
}

const fitnessOnly = (file) => file.startsWith("apps/fitness/");

test("a release refuses an unreviewed pull request merged before the release commit", async () => {
  const { api, paths } = github({ reviewed: [heads[otherAppCommit]] });
  await assert.rejects(
    requireReleaseRange({ previous, sha, git: history() }, api),
    {
      message:
        "Pull request #10 in this release: The pull request lacks its exact-head independent review evidence.",
    },
  );
  // Docs-only pull requests need no review and cost no requests.
  assert.ok(!paths.some((path) => path.includes(docsCommit)));
});

test("every reviewed pull request in the range passes, the release commit included", async () => {
  const { api, paths } = github({
    reviewed: [heads[appCommit], heads[otherAppCommit]],
  });
  assert.deepEqual(
    await requireReleaseRange({ previous, sha, git: history() }, api),
    [10, 12],
  );
  // A release commit that changes none of the application's inputs costs no requests.
  assert.ok(!paths.some((path) => path.includes(sha)));
  // Pull request files are not trusted to exempt a commit that changed reviewed code.
  assert.ok(!paths.some((path) => path.includes("/files")));

  // A release commit that changes a root build input needs review evidence,
  // though the release check's own path list does not include that file.
  const rootInput = history({ files: { [sha]: ["turbo.json"] } });
  const affects = (file) => fitnessOnly(file) || file === "turbo.json";
  await assert.rejects(
    requireReleaseRange(
      { previous, sha, affectsApp: affects, git: rootInput },
      github({ reviewed: [heads[appCommit]] }).api,
    ),
    { message: /^Pull request #13 in this release: / },
  );
  assert.deepEqual(
    await requireReleaseRange(
      { previous, sha, affectsApp: affects, git: rootInput },
      github({ reviewed: [heads[appCommit], heads[sha]] }).api,
    ),
    [10, 13],
  );
});

test("an application release checks only pull requests it builds, plus release code", async () => {
  const { api } = github({ reviewed: [heads[appCommit]] });
  assert.deepEqual(
    await requireReleaseRange(
      { previous, sha, affectsApp: fitnessOnly, git: history() },
      api,
    ),
    [10],
  );
  // Release code outside the application trees counts for every application.
  const releaseCode = history({
    files: { [otherAppCommit]: ["scripts/release-vercel-ci.mjs"] },
  });
  await assert.rejects(
    requireReleaseRange(
      { previous, sha, affectsApp: fitnessOnly, git: releaseCode },
      github({ reviewed: [heads[appCommit]] }).api,
    ),
    { message: /^Pull request #12 in this release: / },
  );
  // A commit with no listed changes is checked.
  const empty = history({ files: { [docsCommit]: [] } });
  await assert.rejects(
    requireReleaseRange(
      { previous, sha, affectsApp: fitnessOnly, git: empty },
      github({ reviewed: [heads[appCommit]] }).api,
    ),
    { message: /without a merged pull request|#11/ },
  );
});

test("a range commit needs native CodeQL and a merged pull request", async () => {
  await assert.rejects(
    requireReleaseRange(
      { previous, sha, git: history() },
      github({
        reviewed: [heads[appCommit], heads[otherAppCommit]],
        codeql: false,
      }).api,
    ),
    { message: /^Pull request #10 in this release: Native CodeQL/ },
  );
  await assert.rejects(
    requireReleaseRange(
      { previous, sha, git: history() },
      github({ pulls: { [appCommit]: [] } }).api,
    ),
    {
      message: `Release commit ${appCommit} reached main without a merged pull request.`,
    },
  );
  // A pull request merged elsewhere does not vouch for the commit.
  await assert.rejects(
    requireReleaseRange(
      { previous, sha, git: history() },
      github({
        pulls: {
          [appCommit]: [
            {
              number: 10,
              merged_at: "2026-12-01T00:00:00Z",
              merge_commit_sha: "f".repeat(40),
              base: { ref: "main", repo: { full_name: repo } },
              head: { sha: heads[appCommit], repo: { full_name: repo } },
            },
          ],
        },
      }).api,
    ),
    { message: /without a merged pull request/ },
  );
});

test("the range must start at an ancestor of the release commit", async () => {
  const { api } = github();
  await assert.rejects(
    requireReleaseRange(
      { previous, sha, git: history({ ancestor: false }) },
      api,
    ),
    {
      message:
        "The previous release is not an ancestor of the release commit in this checkout.",
    },
  );
  await assert.rejects(
    requireReleaseRange({ previous: "HEAD~1", sha, git: history() }, api),
    { message: "The release range requires full commit SHAs." },
  );
  assert.deepEqual(
    await requireReleaseRange({ previous: sha, sha, git: history() }, api),
    [],
  );
});

test("a first release checks the release commit alone", async () => {
  const firstHistory = (files) => (args) => {
    if (args[0] === "rev-parse") {
      assert.deepEqual(args, ["rev-parse", "--verify", `${sha}^{commit}`]);
      return `${sha}\n`;
    }
    if (args[0] === "diff") return files.map((name) => `${name}\0`).join("");
    throw new Error(`Unexpected git ${args.join(" ")}`);
  };
  const affects = (file) => fitnessOnly(file) || file === "turbo.json";
  await assert.rejects(
    requireReleaseRange(
      {
        previous: null,
        sha,
        affectsApp: affects,
        git: firstHistory(["turbo.json"]),
      },
      github().api,
    ),
    { message: /^Pull request #13 in this release: / },
  );
  assert.deepEqual(
    await requireReleaseRange(
      {
        previous: null,
        sha,
        affectsApp: affects,
        git: firstHistory(["turbo.json"]),
      },
      github({ reviewed: [heads[sha]] }).api,
    ),
    [13],
  );
  assert.deepEqual(
    await requireReleaseRange(
      {
        previous: null,
        sha,
        affectsApp: affects,
        git: firstHistory(["docs/a.md"]),
      },
      github().api,
    ),
    [],
  );
  await assert.rejects(
    requireReleaseRange(
      { previous: undefined, sha, git: firstHistory([]) },
      github().api,
    ),
    { message: "The release range requires full commit SHAs." },
  );
});

test("range review covers reviewed paths and treats an empty change list as reviewed code", () => {
  assert.equal(rangeCommitNeedsReview([]), true);
  assert.equal(rangeCommitNeedsReview(["docs/guide.md"]), false);
  assert.equal(rangeCommitNeedsReview(["packages/ui/src/button.tsx"]), true);
  assert.equal(
    rangeCommitNeedsReview(["packages/ui/src/button.tsx"], fitnessOnly),
    false,
  );
  assert.equal(rangeCommitNeedsReview(["bun.lock"], fitnessOnly), true);
  assert.equal(
    rangeCommitNeedsReview(
      [".github/workflows/deploy-vercel.yml"],
      fitnessOnly,
    ),
    true,
  );
  // A root build input that selects the app's build counts, though it is not
  // release code.
  const root = fileURLToPath(new URL("..", import.meta.url));
  const www = loadApplications(root).find((app) => app.name === "www");
  const inputDirs = appInputDirectories(www, root);
  const affectsWww = (file) => fileAffectsApp(file, { app: www, inputDirs });
  assert.equal(affectsWww("turbo.json"), true);
  assert.equal(rangeCommitNeedsReview(["turbo.json"], affectsWww), true);
  assert.equal(rangeCommitNeedsReview(["docs/guide.md"], affectsWww), false);
});

test("release arguments take an optional range start", () => {
  const previousSha = "e".repeat(40);
  assert.deepEqual(releaseArguments(["--sha", sha]), { sha });
  assert.deepEqual(
    releaseArguments(["--sha", sha, "--previous", previousSha, "--app", "jp"]),
    { sha, previous: previousSha, app: "jp" },
  );
  assert.deepEqual(
    releaseArguments(["--previous", previousSha, "--sha", sha]),
    { sha, previous: previousSha },
  );
  for (const args of [
    ["--sha", sha, "--app", "jp"],
    ["--sha", sha, "--previous"],
    ["--sha", sha, "--previous", previousSha, "--previous", previousSha],
    ["--sha", sha, "--previous-from", "deploy-jp.yml"],
    ["--sha", sha, "--previous", previousSha, "--app", "../jp"],
  ]) {
    assert.throws(() => releaseArguments(args), { message: /^Usage: / });
  }
  assert.throws(() => releaseArguments(["--sha", sha, "--previous", "main"]), {
    message: "The previous release must be a full commit SHA.",
  });
});

const workflowRun = (id, overrides = {}) => ({
  id,
  run_attempt: 1,
  head_branch: "main",
  path: ".github/workflows/deploy-jp.yml",
  repository: { full_name: repo },
  head_repository: { full_name: repo },
  status: "completed",
  conclusion: "success",
  display_title: `Deploy JP (${String(id).padStart(40, "a").slice(-40)})`,
  event: "workflow_run",
  ...overrides,
});
const runSha = (id) => String(id).padStart(40, "a").slice(-40);

function releaseHistory(runs, jobs, { total = runs.length } = {}) {
  const paths = [];
  const api = async (path) => {
    paths.push(path);
    const page = /\/runs\?per_page=100&page=(\d+)$/.exec(path)?.[1];
    if (page) {
      assert.ok(!path.includes("branch="));
      const start = (Number(page) - 1) * 100;
      return {
        total_count: total,
        workflow_runs: runs.slice(start, start + 100),
      };
    }
    const [, id, attempt] =
      /\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(path) ?? [];
    const job = jobs[`${id}-${attempt}`] ?? jobs[id];
    if (job) return { total_count: 1, jobs: [job] };
    throw new Error(`Unexpected path ${path}`);
  };
  return { api, paths };
}
const deployJob = (...steps) => ({
  name: "Deploy",
  conclusion: "success",
  steps: steps.map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
  })),
});
const deployStep = "Deploy without replacing provisioned runtime secrets";
const check = "Check whether release commit is still current main";

test("the previous release is the newest deploy or unchanged baseline", async () => {
  const baseline = "c".repeat(40);
  const runs = [
    workflowRun(9, { status: "in_progress", conclusion: null }),
    workflowRun(8, { conclusion: "failure" }),
    workflowRun(7, { head_branch: "feature" }),
    workflowRun(6),
    workflowRun(5),
    workflowRun(4),
  ];
  const jobs = {
    8: deployJob(check),
    6: deployJob(check),
    5: deployJob(`Confirm unchanged deployment (${baseline})`),
    4: deployJob(deployStep),
  };
  const { api, paths } = releaseHistory(runs, jobs);
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps: [deployStep],
      currentRunId: 9,
      api,
    }),
    { sha: baseline },
  );
  // The running attempt is not inspected.
  assert.ok(!paths.some((path) => path.includes("/runs/9/")));
  // A run that failed after its deploy step succeeded is a release.
  const failedAfter = releaseHistory(runs, {
    ...jobs,
    8: { ...deployJob(check, deployStep), conclusion: "failure" },
  });
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps: [deployStep],
      currentRunId: 9,
      api: failedAfter.api,
    }),
    { sha: runSha(8) },
  );
});

test("earlier attempts of a rerun count, including the running workflow's own", async () => {
  const submit = "Submit the build to TestFlight";
  const ios = (id, overrides) =>
    workflowRun(id, {
      path: ".github/workflows/deploy-fitness-ios.yml",
      display_title: "Deploy Fitness iOS",
      event: "workflow_dispatch",
      head_sha: runSha(id),
      ...overrides,
    });
  // Attempt 1 submitted; attempt 2 failed before submitting.
  const rerun = releaseHistory(
    [ios(3, { run_attempt: 2, conclusion: "failure" })],
    { "3-2": deployJob(check), "3-1": deployJob(check, submit) },
  );
  assert.deepEqual(
    await previousReleaseSha("deploy-fitness-ios.yml", {
      deploySteps: [submit],
      api: rerun.api,
    }),
    { sha: runSha(3) },
  );
  // The running workflow's attempt 2 checks its own attempt 1.
  const running = releaseHistory(
    [ios(4, { run_attempt: 2, status: "in_progress", conclusion: null })],
    { "4-1": deployJob(check, submit) },
  );
  assert.deepEqual(
    await previousReleaseSha("deploy-fitness-ios.yml", {
      deploySteps: [submit],
      currentRunId: 4,
      currentRunAttempt: 2,
      api: running.api,
    }),
    { sha: runSha(4) },
  );
  // A dispatched run without a titled commit uses its main commit.
  assert.equal(runSha(4), ios(4).head_sha);
});

test("without a release in the readable history nothing is settled", async () => {
  const deploySteps = [deployStep];
  const running = workflowRun(2, { status: "in_progress", conclusion: null });
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps,
      currentRunId: 2,
      api: releaseHistory([running], {}).api,
    }),
    { sha: null },
  );
  // Past the page or job lookup budget nothing is settled.
  const many = Array.from({ length: 250 }, (_, index) =>
    workflowRun(1000 - index, { conclusion: "skipped" }),
  );
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps,
      maxPages: 2,
      api: releaseHistory(many, {}).api,
    }),
    { sha: null },
  );
  const quiet = Array.from({ length: 3 }, (_, index) =>
    workflowRun(10 - index),
  );
  const jobs = Object.fromEntries(
    quiet.map((run) => [run.id, deployJob("Nothing to release")]),
  );
  jobs[8] = deployJob(deployStep);
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps,
      maxJobLookups: 2,
      api: releaseHistory(quiet, jobs).api,
    }),
    { sha: null },
  );
  // With budget to reach it, the release is found.
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps,
      maxJobLookups: 3,
      api: releaseHistory(quiet, jobs).api,
    }),
    { sha: runSha(8) },
  );
});

test("qualification after the range check must match the first", () => {
  const first = {
    sha,
    qualityRunId: 23,
    qualityAttempt: 1,
    pullRequest: 12,
  };
  requireSameQualification(first, { ...first, rangePullRequests: [] });
  for (const change of [
    { qualityAttempt: 2 },
    { qualityRunId: 24 },
    { pullRequest: 13 },
  ])
    assert.throws(
      () => requireSameQualification(first, { ...first, ...change }),
      {
        message: "Release qualification changed during inspection.",
      },
    );
});

test("a run's previous-release step carries the release past later failures", async () => {
  const anchor = "f".repeat(40);
  const failures = Array.from({ length: 5 }, (_, index) =>
    workflowRun(100 - index, { conclusion: "failure" }),
  );
  const jobs = Object.fromEntries(
    failures.map((run) => [
      run.id,
      {
        ...deployJob(`Previous release (${anchor})`),
        conclusion: "failure",
      },
    ]),
  );
  const { api, paths } = releaseHistory(failures, jobs);
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps: [deployStep],
      maxJobLookups: 1,
      api,
    }),
    { sha: anchor },
  );
  assert.equal(paths.filter((path) => path.includes("/jobs")).length, 1);
  // Two different carried commits in one attempt settle nothing.
  const mixed = releaseHistory(failures.slice(0, 1), {
    100: deployJob(
      `Previous release (${anchor})`,
      `Confirm unchanged deployment (${"e".repeat(40)})`,
    ),
  });
  assert.deepEqual(
    await previousReleaseSha("deploy-jp.yml", {
      deploySteps: [deployStep],
      api: mixed.api,
    }),
    { sha: null },
  );
});

test("the previous-release command takes one destination and at least one deploy step", () => {
  const script = fileURLToPath(new URL("./release-scope.mjs", import.meta.url));
  const from = ["--previous-release-from", "deploy-jp.yml"];
  const step = ["--deploy-step", "Deploy"];
  for (const args of [
    [...from, ...step],
    [
      ...from,
      "--out",
      "/nonexistent/a",
      "--github-output",
      "/nonexistent/b",
      ...step,
    ],
    [...from, "--out", "/nonexistent/a"],
    [...from, "--out", "/nonexistent/a", ...step, "--deploy-step"],
    [...from, "--out", "/nonexistent/a", "--out", "/nonexistent/b", ...step],
    [...from, "--out", "/nonexistent/a", ...step, "--unknown", "x"],
    [...from, "--out", "/nonexistent/a", ...step, "--named-release", "main"],
    [
      ...from,
      "--out",
      "/nonexistent/a",
      ...step,
      "--named-release",
      "",
      "--named-release",
      "d".repeat(40),
    ],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /^Usage: .*--previous-release-from/);
  }
});

test("a named previous release counts only when one of its runs completed the deploy step", async () => {
  const submit = "Submit the build to TestFlight";
  const named = "d".repeat(40);
  const iosRun = (id, overrides = {}) =>
    workflowRun(id, {
      path: ".github/workflows/deploy-fitness-ios.yml",
      event: "workflow_dispatch",
      display_title: "Deploy Fitness iOS",
      head_sha: named,
      ...overrides,
    });
  const confirm = async (runs, jobs, options = {}) => {
    const paths = [];
    const api = async (path) => {
      paths.push(path);
      if (path.includes("/workflows/deploy-fitness-ios.yml/runs?")) {
        assert.ok(path.includes(`head_sha=${named}`));
        return { total_count: runs.length, workflow_runs: runs };
      }
      const [, id, attempt] =
        /\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(path) ?? [];
      const job = jobs[`${id}-${attempt}`];
      return { total_count: job ? 1 : 0, jobs: job ? [job] : [] };
    };
    const sha = await confirmedReleaseSha("deploy-fitness-ios.yml", {
      sha: named,
      deploySteps: [submit],
      currentRunId: 99,
      api,
      ...options,
    });
    return { sha, paths };
  };

  // The second attempt failed; the first submitted the build.
  const rerun = await confirm(
    [iosRun(5, { run_attempt: 2, conclusion: "failure" })],
    {
      "5-2": {
        ...deployJob("Find the previous release"),
        conclusion: "failure",
      },
      "5-1": deployJob(submit),
    },
  );
  assert.equal(rerun.sha, named);

  // Runs that never submitted, came from another branch, workflow or
  // repository, or are the running one confirm nothing.
  for (const run of [
    iosRun(6),
    iosRun(7, { head_branch: "feature" }),
    iosRun(8, { path: ".github/workflows/deploy-jp.yml" }),
    iosRun(9, { head_repository: { full_name: "someone/bent-mono" } }),
    iosRun(99),
  ]) {
    const result = await confirm([run], {
      "6-1": deployJob("Find the previous release"),
      [`${run.id}-1`]:
        run.id === 6
          ? deployJob("Find the previous release")
          : deployJob(submit),
    });
    assert.equal(result.sha, null, `run ${run.id}`);
  }

  // A listing that does not hold every run for the commit is not trusted.
  const partial = await confirmedReleaseSha("deploy-fitness-ios.yml", {
    sha: named,
    deploySteps: [submit],
    api: async () => ({ total_count: 101, workflow_runs: [iosRun(5)] }),
  });
  assert.equal(partial, null);

  // The job lookups are bounded.
  const many = Array.from({ length: 30 }, (_, index) => iosRun(index + 1));
  const bounded = await confirm(
    many,
    { "30-1": deployJob(submit) },
    { maxJobLookups: 20 },
  );
  assert.equal(bounded.sha, null);
  assert.equal(
    bounded.paths.filter((path) => path.includes("/jobs")).length,
    20,
  );

  // Malformed commits are refused without a request.
  assert.equal(
    await confirmedReleaseSha("deploy-fitness-ios.yml", {
      sha: "main",
      deploySteps: [submit],
      api: async () => assert.fail("no request"),
    }),
    null,
  );
});

const legacyLog = (released, checkout = released.slice(0, 7)) =>
  [
    "2026-11-30T09:06:29.7646750Z   ref: " + released,
    "2026-11-30T09:06:29.7661688Z   RELEASE_SHA: " + released,
    "2026-11-30T09:06:33.6507277Z HEAD is now at " +
      checkout +
      " fix: a change (#1)",
    "2026-11-30T09:06:34.0000000Z   RELEASE_SHA: " + released,
  ].join("\n");

test("a release run titled without its commit is read from its deploy job's log", async () => {
  const legacy = "e".repeat(40);
  const older = "f".repeat(40);
  const runs = [
    workflowRun(9, { conclusion: "failure" }),
    workflowRun(8, { display_title: "Deploy JP" }),
    workflowRun(7, { display_title: "Deploy JP" }),
  ];
  const jobs = {
    9: deployJob(check),
    8: { ...deployJob(deployStep), id: 80 },
    7: { ...deployJob(deployStep), id: 70 },
  };
  const read = async (logs) => {
    const { api } = releaseHistory(runs, jobs);
    const requested = [];
    const result = await previousReleaseSha("deploy-jp.yml", {
      deploySteps: [deployStep],
      api,
      jobLog: async (id) => {
        requested.push(id);
        return logs[id];
      },
    });
    return { ...result, requested };
  };
  assert.deepEqual(
    await read({ 80: legacyLog(legacy), 70: legacyLog(older) }),
    {
      sha: legacy,
      requested: [80],
    },
  );
  // A log that is missing or disagrees with itself moves to an older release.
  for (const log of [
    undefined,
    legacyLog(legacy, "0000000"),
    legacyLog(legacy) +
      "\n2026-11-30T09:07:00.0000000Z   RELEASE_SHA: " +
      older,
  ])
    assert.deepEqual(await read({ 80: log, 70: legacyLog(older) }), {
      sha: older,
      requested: [80, 70],
    });
});

test("a logged release needs one RELEASE_SHA and a matching checkout", () => {
  const released = "e".repeat(40);
  assert.equal(loggedReleaseSha(legacyLog(released)), released);
  assert.equal(loggedReleaseSha(legacyLog(released, released)), released);
  assert.equal(loggedReleaseSha(null), null);
  assert.equal(loggedReleaseSha(""), null);
  // Printed text that is not a step's environment listing does not count.
  assert.equal(
    loggedReleaseSha(
      "2026-11-30T09:06:29Z RELEASE_SHA: " +
        released +
        "\n2026-11-30T09:06:33Z HEAD is now at eeeeeee x",
    ),
    null,
  );
  assert.equal(
    loggedReleaseSha("2026-11-30T09:06:29Z   RELEASE_SHA: " + released),
    null,
  );
});

test("each database operation starts from its own previous release", async () => {
  const migrate = "Apply and verify the production schema";
  const raise = "Raise the active records contract";
  const migrated = "1".repeat(40);
  const raisedAnchor = "2".repeat(40);
  const runs = [
    workflowRun(9, { conclusion: "failure" }),
    workflowRun(8),
    workflowRun(7),
  ];
  const jobs = {
    9: deployJob(`Previous raise release (${raisedAnchor})`),
    8: deployJob(raise),
    7: { ...deployJob(`Previous migrate release (${migrated})`) },
  };
  const find = (deployStep, anchor) =>
    previousReleaseSha("deploy-jp.yml", {
      deploySteps: [deployStep],
      anchor,
      api: releaseHistory(runs, jobs).api,
    });
  assert.deepEqual(await find(migrate, "Previous migrate release"), {
    sha: migrated,
  });
  assert.deepEqual(await find(raise, "Previous raise release"), {
    sha: raisedAnchor,
  });
  await assert.rejects(
    find(migrate, "Previous (release"),
    /Invalid anchor label/,
  );

  const workflow = readFileSync(
    new URL(
      "../.github/workflows/deploy-fitness-database.yml",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    workflow,
    /migrate\) step="Apply and verify the production schema" ;;/,
  );
  assert.match(workflow, /raise\) step="Raise the active records contract" ;;/);
  assert.match(
    workflow,
    /--deploy-step "\$step" --anchor "Previous \$OPERATION release"/,
  );
  assert.match(
    workflow,
    /- name: Previous \$\{\{ inputs\.operation \}\} release \(\$\{\{ steps\.previous\.outputs\.sha \}\}\)/,
  );
  assert.doesNotMatch(
    workflow,
    /--deploy-step "Apply[^\n]*\n[^\n]*--deploy-step "Raise/,
  );
});
