import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  githubApi,
  needsReview,
  releaseArguments,
  requireReleaseChecks,
  validateReleaseEvent,
} from "./require-release-checks.mjs";
import {
  configuredDatabaseId,
  hasNoPendingMigrations,
} from "./require-no-pending-migrations.mjs";
import {
  requireBrowserSuites,
  withRetries,
} from "./require-browser-suites.mjs";

const sha = "a".repeat(40);
const head = "b".repeat(40);
const repo = "bentbrain/bent-mono";
const workflow = {
  id: 12,
  path: ".github/workflows/quality.yml",
  state: "active",
};
const run = {
  id: 23,
  head_sha: sha,
  head_branch: "main",
  event: "push",
  path: workflow.path,
  workflow_id: workflow.id,
  repository: { full_name: repo },
  head_repository: { full_name: repo },
  status: "completed",
  conclusion: "success",
  run_attempt: 2,
};
const names = [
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
  "CodeQL Go",
  "climate-signer",
  "Release qualification",
];
const qualitySource = () =>
  readFile(
    new URL("../.github/workflows/quality.yml", import.meta.url),
    "utf8",
  );
const qualityJob = (source, name) =>
  source.split(`\n  ${name}:\n`)[1]?.split(/^  [a-z][a-z0-9-]*:$/m)[0];
// Reads a job's `needs` as a flow list, a block list or a single job.
const jobDependencies = (job) => {
  const match = job.match(
    /^    needs:(?: \[([^\]]+)\]$| (\S+)$|\n((?:      - \S+\n)+))/m,
  );
  if (!match) return undefined;
  if (match[3])
    return [...match[3].matchAll(/^      - (\S+)$/gm)].map((item) => item[1]);
  return (match[1] ?? match[2]).split(",").map((value) => value.trim());
};

test("the production aggregate depends on every Quality job and runs after failures", async () => {
  const source = await qualitySource();
  const declared = [
    ...source.split("\njobs:\n")[1].matchAll(/^  ([a-z][a-z0-9-]*):$/gm),
  ].map((match) => match[1]);
  const aggregate = qualityJob(source, "release-qualification");
  assert.ok(aggregate?.includes("    if: always()"));
  const dependencies = jobDependencies(aggregate);
  assert.deepEqual(dependencies, [
    "checks",
    "browser",
    "public-source",
    "secrets",
    "dependencies",
    "codeql",
    "codeql-go",
    "climate-signer",
  ]);
  const browserDependencies = jobDependencies(qualityJob(source, "browser"));
  assert.deepEqual(browserDependencies, ["ci-scope", "browser-suite"]);
  assert.deepEqual(
    [...new Set([...dependencies, ...browserDependencies])].sort(),
    declared.filter((name) => name !== "release-qualification").sort(),
  );
  assert.ok(
    aggregate.includes(
      'Object.values(jobs).some(job => job.result !== "success")',
    ),
  );
  assert.ok(
    aggregate.includes(
      '["checks", "browser", "public-source", "secrets", "dependencies", "codeql", "codeql-go", "climate-signer"];',
    ),
  );
});

test("one CI scope job selects the browser suites", async () => {
  const source = await qualitySource();
  const scope = qualityJob(source, "ci-scope");
  assert.match(scope, /^    name: Select CI scope$/m);
  assert.ok(scope.includes("run: node scripts/ci-scope.mjs"));
  assert.ok(!source.includes("browser-scope"));
  const suite = qualityJob(source, "browser-suite");
  assert.ok(
    suite.includes(
      "    needs: ci-scope\n    if: needs.ci-scope.outputs.has_work == 'true'\n",
    ),
  );
});

const timeouts = (source, name) => {
  const body = qualityJob(source, name);
  return {
    body,
    minutes: Number(body?.match(/^    timeout-minutes: (\d+)$/m)?.[1]),
  };
};
test("every Quality job stops within 15 minutes and the longest job chain stays under 30", async () => {
  const source = await qualitySource();
  const declared = [
    ...source.split("\njobs:\n")[1].matchAll(/^  ([a-z][a-z0-9-]*):$/gm),
  ].map((match) => match[1]);
  const limits = Object.fromEntries(
    declared.map((name) => [name, timeouts(source, name)]),
  );
  for (const [name, { minutes }] of Object.entries(limits)) {
    assert.ok(
      Number.isInteger(minutes) && minutes > 0 && minutes <= 15,
      `${name} needs a job timeout of at most 15 minutes`,
    );
  }
  assert.equal(limits["browser-suite"].minutes, 15);
  const needs = (body) => jobDependencies(body) ?? [];
  const longest = (name) =>
    limits[name].minutes +
    Math.max(0, ...needs(limits[name].body).map(longest));
  assert.ok(
    longest("release-qualification") < 30,
    `The longest Quality chain takes ${longest("release-qualification")} minutes`,
  );
});
test("the required browser aggregate only admits successful work or an intentional empty matrix", async () => {
  const source = await qualitySource();
  const job = qualityJob(source, "browser");
  assert.match(job, /^    name: browser$\n    if: always\(\)$/m);
  assert.ok(
    job.includes("BROWSER_MATRIX: ${{ needs.ci-scope.outputs.matrix }}"),
  );
  assert.ok(job.includes("run: node scripts/require-browser-suites.mjs"));
  assert.ok(
    qualityJob(source, "browser-suite").includes("name: ${{ matrix.name }}"),
  );

  const env = {
    SCOPE_RESULT: "success",
    HAS_WORK: "false",
    SUITE_RESULT: "skipped",
    BROWSER_MATRIX: JSON.stringify({ include: [] }),
  };
  let lookups = 0;
  const readJobs = () => {
    lookups++;
    return [];
  };
  assert.equal(
    requireBrowserSuites(env, readJobs),
    "No browser suites selected.",
  );
  for (const override of [
    { SCOPE_RESULT: "failure" },
    { SCOPE_RESULT: "skipped" },
    { SUITE_RESULT: "failure" },
    { SUITE_RESULT: "success" },
    { HAS_WORK: "" },
    { HAS_WORK: "true" },
    { BROWSER_MATRIX: "{}" },
    { BROWSER_MATRIX: '{"include":[{}]}' },
  ]) {
    assert.throws(() =>
      requireBrowserSuites({ ...env, ...override }, readJobs),
    );
  }
  assert.equal(
    lookups,
    0,
    "An empty or invalid plan does not query the Actions API.",
  );
});

test("a successful matrix summary still requires one completed success for every shard", () => {
  const include = ["Browser jp (1/2)", "Browser jp (2/2)"].map((name) => ({
    name,
  }));
  const env = {
    SCOPE_RESULT: "success",
    HAS_WORK: "true",
    SUITE_RESULT: "success",
    BROWSER_MATRIX: JSON.stringify({ include }),
    GITHUB_RUN_ID: "23",
  };
  const [first, second] = include.map(({ name }) => ({
    name,
    run_id: 23,
    status: "completed",
    conclusion: "success",
  }));
  assert.equal(
    requireBrowserSuites(env, () => [first, second]),
    "All 2 selected browser jobs passed.",
  );
  assert.throws(() => requireBrowserSuites(env, () => [first]), /found 0/);
  assert.throws(
    () => requireBrowserSuites(env, () => [first, second, second]),
    /found 2/,
  );
  for (const override of [
    { conclusion: "cancelled" },
    { conclusion: "failure" },
    { conclusion: "skipped" },
    { status: "in_progress", conclusion: null },
    { run_id: 22 },
  ]) {
    assert.throws(
      () =>
        requireBrowserSuites(env, () => [first, { ...second, ...override }]),
      /Browser jp \(2\/2\) did not pass/,
    );
  }
  for (const result of ["failure", "cancelled", "skipped"])
    assert.throws(
      () =>
        requireBrowserSuites({ ...env, SUITE_RESULT: result }, () => [
          first,
          second,
        ]),
      /validation incomplete/,
    );
});
test("browser validation reads the run's check suite through gh and judges each shard's newest attempt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fake-gh-"));
  try {
    const log = join(dir, "calls.jsonl");
    await writeFile(
      join(dir, "gh"),
      `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const path = args.at(-1);
const run = (id, name, conclusion) => ({
  name,
  status: "completed",
  conclusion,
  details_url: "https://github.com/o/r/actions/runs/" + id + "/job/" + name.length,
});
if (path === "/repos/o/r/actions/runs/23") {
  console.log(JSON.stringify({ check_suite_id: 99 }));
} else if (path === "/repos/o/r/check-suites/99/check-runs?filter=latest&per_page=100") {
  const second = process.env.FAKE_SECOND ?? "success";
  const secondRun = process.env.FAKE_SECOND_RUN ?? "23";
  console.log(JSON.stringify([
    { check_runs: [run(23, "Browser jp (1/2)", "success")] },
    { check_runs: [run(secondRun, "Browser jp (2/2)", second)] },
  ]));
} else {
  process.exit(1);
}
`,
      { mode: 0o755 },
    );
    const include = ["Browser jp (1/2)", "Browser jp (2/2)"].map((name) => ({
      name,
    }));
    const env = {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "o/r",
      SCOPE_RESULT: "success",
      HAS_WORK: "true",
      SUITE_RESULT: "success",
      BROWSER_MATRIX: JSON.stringify({ include }),
      GITHUB_RUN_ID: "23",
    };
    assert.equal(
      requireBrowserSuites(env),
      "All 2 selected browser jobs passed.",
    );
    const calls = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(calls, [
      ["api", "/repos/o/r/actions/runs/23"],
      [
        "api",
        "--paginate",
        "--slurp",
        "/repos/o/r/check-suites/99/check-runs?filter=latest&per_page=100",
      ],
    ]);
    assert.throws(
      () => requireBrowserSuites({ ...env, FAKE_SECOND: "failure" }),
      /Browser jp \(2\/2\) did not pass/,
    );
    assert.throws(
      () => requireBrowserSuites({ ...env, FAKE_SECOND_RUN: "22" }),
      /Browser jp \(2\/2\) did not pass/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("browser validation retries a failed jobs read, then reports the last error", () => {
  const pauses = [];
  let reads = 0;
  assert.equal(
    withRetries(
      () => {
        reads++;
        if (reads < 3) throw new Error("gh: Server Error (HTTP 502)");
        return "jobs";
      },
      [1, 2, 3],
      (ms) => pauses.push(ms),
    ),
    "jobs",
  );
  assert.deepEqual(pauses, [1, 2]);
  reads = 0;
  assert.throws(
    () =>
      withRetries(
        () => {
          reads++;
          throw new Error("gh: Server Error (HTTP 502)");
        },
        [1, 2],
        () => {},
      ),
    /HTTP 502/,
  );
  assert.equal(reads, 3);
});

test("only an empty cf pending-migration list permits the migration-free release route", () => {
  assert.equal(hasNoPendingMigrations("[]\n"), true);
  for (const output of [
    "",
    "[",
    "{}",
    "null",
    "No migrations to apply",
    "✅ No migrations to apply!",
    '[{"Name":"0004_pending.sql"}]',
    '["0004_pending.sql"]',
  ]) {
    assert.equal(hasNoPendingMigrations(output), false, output);
  }
});
test("the pending-migration guard resolves only a configured D1 database ID", () => {
  const id = "494e1afb-5e5f-4268-b07d-f298abdc2a7d";
  assert.equal(
    configuredDatabaseId({ worker: { env: { DB: { type: "d1", id } } } }, "DB"),
    id,
  );
  for (const config of [
    undefined,
    {},
    { worker: { env: {} } },
    { worker: { env: { DB: { type: "kv", id } } } },
    { worker: { env: { DB: { type: "d1" } } } },
    { worker: { env: { DB: { type: "d1", id: "jp-bent-build" } } } },
    { worker: { env: { DB: { type: "d1", id: `${id} --local` } } } },
  ]) {
    assert.throws(
      () => configuredDatabaseId(config, "DB"),
      /D1 binding DB with a database ID is required/,
    );
  }
});
const pendingGuard = fileURLToPath(
  new URL("./require-no-pending-migrations.mjs", import.meta.url),
);
async function runPendingGuard({
  args = ["DB"],
  config = 'export default { worker: { env: { DB: { type: "d1", id: "494e1afb-5e5f-4268-b07d-f298abdc2a7d" } } } };\n',
  cf = 'process.stdout.write("[]\\n");',
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), "pending-migrations-"));
  try {
    if (config !== null)
      await writeFile(join(directory, "cloudflare.config.ts"), config);
    const calls = join(directory, "calls.json");
    await writeFile(
      join(directory, "bun"),
      `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)));\n${cf}\n`,
    );
    await chmod(join(directory, "bun"), 0o700);
    const result = spawnSync(process.execPath, [pendingGuard, ...args], {
      cwd: directory,
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}` },
      encoding: "utf8",
    });
    const argv = await readFile(calls, "utf8").then(JSON.parse, () => null);
    return { ...result, argv };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
test("the pending-migration guard lists remote migrations for the configured database", async () => {
  const result = await runPendingGuard();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "No pending D1 migrations.\n");
  assert.deepEqual(result.argv, [
    "x",
    "cf",
    "d1",
    "migrations",
    "list",
    "494e1afb-5e5f-4268-b07d-f298abdc2a7d",
  ]);
});
test("the pending-migration guard fails closed before or after listing", async () => {
  const unable = /Unable to verify pending D1 migrations/;
  for (const [options, message, listed] of [
    [{ args: [] }, /Provide the configured D1 binding name/, false],
    [{ args: ["db"] }, /Provide the configured D1 binding name/, false],
    [
      { args: ["DB", "--local"] },
      /Provide the configured D1 binding name/,
      false,
    ],
    [{ config: null }, unable, false],
    [{ config: "export default {" }, unable, false],
    [
      { args: ["MEDIA"] },
      /D1 binding MEDIA with a database ID is required/,
      false,
    ],
    [{ cf: "process.exit(1);" }, unable, true],
    [{ cf: 'process.kill(process.pid, "SIGTERM");' }, unable, true],
    [
      { cf: 'process.stdout.write("x".repeat(1024 * 1024 + 1));' },
      unable,
      true,
    ],
    [
      {
        cf: 'process.stdout.write(JSON.stringify([{ Name: "0004_pending.sql" }]));',
      },
      /Pending or unrecognized migrations/,
      true,
    ],
    [
      { cf: 'process.stdout.write("No migrations to apply!");' },
      /Pending or unrecognized migrations/,
      true,
    ],
  ]) {
    const result = await runPendingGuard(options);
    assert.notEqual(result.status, 0, JSON.stringify(options));
    assert.match(result.stderr, message, JSON.stringify(options));
    assert.equal(result.argv !== null, listed, JSON.stringify(options));
    assert.equal(result.stdout.includes("No pending D1 migrations"), false);
  }
});
test("JP rejects untrusted workflow-run heads before checkout in the protected job", async () => {
  const source = await readFile(
    new URL("../.github/workflows/deploy-jp.yml", import.meta.url),
    "utf8",
  );
  const condition = source.split("    if: >-\n")[1]?.split("    runs-on:")[0];
  assert.ok(condition?.includes("github.repository == 'bentbrain/bent-mono'"));
  assert.ok(condition?.includes("github.ref == 'refs/heads/main'"));
  assert.ok(condition?.includes("github.event.workflow_run.event == 'push'"));
  assert.ok(
    condition?.includes(
      "github.event.workflow_run.head_repository.full_name == 'bentbrain/bent-mono'",
    ),
  );
});
function fixture(change = () => {}) {
  const data = {
    main: { object: { sha } },
    workflow: structuredClone(workflow),
    runs: [structuredClone(run)],
    jobs: names.map((name) => ({
      name,
      head_sha: sha,
      status: "completed",
      conclusion: "success",
    })),
    pulls: [
      {
        number: 2,
        merged_at: "2026-11-05T00:00:00Z",
        merge_commit_sha: sha,
        base: { ref: "main", repo: { full_name: repo } },
        head: { sha: head, repo: { full_name: repo } },
      },
    ],
    checks: [
      {
        name: "CodeQL",
        app: { slug: "github-advanced-security" },
        head_sha: head,
        status: "completed",
        conclusion: "success",
      },
    ],
    statuses: [
      {
        context: "Independent review",
        state: "success",
        target_url: `https://github.com/${repo}/pull/2#issuecomment-123`,
      },
    ],
    files: [{ filename: "apps/toolbar/src/server/app.ts" }],
    finalRun: structuredClone(run),
  };
  change(data);
  let mainCalls = 0;
  let qualityLists = 0;
  const api = async (path) => {
    api.paths.push(path);
    if (path.endsWith("/git/ref/heads/main"))
      return data.changedMain && ++mainCalls > 1 ? data.changedMain : data.main;
    if (path.endsWith("/workflows/quality.yml")) return data.workflow;
    // A later listing answers with the runs that appeared while qualification was under way.
    if (path.includes("/workflows/12/runs?"))
      return {
        workflow_runs: (++qualityLists > 1 && data.laterRuns) || data.runs,
      };
    if (path.includes("/attempts/2/jobs?")) return { jobs: data.jobs };
    if (path.includes("/check-runs?")) return { check_runs: data.checks };
    if (path.includes("/pulls/2/files?")) return data.files;
    if (path.includes("/pulls?")) return data.pulls;
    if (path.includes("/statuses?")) return data.statuses;
    if (path.endsWith("/actions/runs/23")) return data.finalRun;
    throw new Error(`Unexpected qualification request: ${path}`);
  };
  api.paths = [];
  return api;
}
test("qualifies exact successful main and reviewed merged PR using the latest run attempt", async () => {
  const api = fixture();
  assert.deepEqual(await requireReleaseChecks(sha, api), {
    sha,
    qualityRunId: 23,
    qualityAttempt: 2,
    pullRequest: 2,
  });
  // The Quality run is read and listed again after every other inspection, and main is read last.
  assert.deepEqual(
    api.paths.slice(-3).map((path) => path.replace(/runs\?.*$/, "runs?")),
    [
      "/repos/bentbrain/bent-mono/actions/runs/23",
      "/repos/bentbrain/bent-mono/actions/workflows/12/runs?",
      "/repos/bentbrain/bent-mono/git/ref/heads/main",
    ],
  );
  // Release qualification reads only the Quality workflow's runs.
  for (const path of api.paths.filter((path) => path.includes("/workflows/")))
    assert.match(path, /\/workflows\/(?:quality\.yml$|12\/runs\?)/, path);
});
test("a newer run or a new attempt that appears during qualification supersedes the selected run", async () => {
  const changed = {
    message: "Release qualification changed during inspection.",
  };
  const qualitySuperseded = [
    (d) => {
      d.laterRuns = [
        d.runs[0],
        {
          ...run,
          id: 24,
          status: "in_progress",
          conclusion: null,
          run_attempt: 1,
        },
      ];
    },
    (d) => {
      d.laterRuns = [d.runs[0], { ...run, id: 24, run_attempt: 1 }];
    },
    (d) => {
      d.laterRuns = [
        { ...run, run_attempt: 3, status: "queued", conclusion: null },
      ];
    },
    (d) => {
      d.laterRuns = [{ ...run, conclusion: "failure" }];
    },
    // The selected run disappears from the listing.
    (d) => {
      d.laterRuns = [{ ...run, id: 7 }];
    },
  ];
  for (const mutate of qualitySuperseded)
    await assert.rejects(requireReleaseChecks(sha, fixture(mutate)), changed);
  // A newer run outside the eligible set does not supersede the selected one.
  const ignored = (d) => {
    d.laterRuns = [
      d.runs[0],
      { ...run, id: 24, head_sha: head },
      { ...run, id: 25, event: "pull_request" },
      { ...run, id: 26, head_branch: "topic" },
      { ...run, id: 27, head_repository: { full_name: "fork/repo" } },
    ];
  };
  assert.deepEqual(await requireReleaseChecks(sha, fixture(ignored)), {
    sha,
    qualityRunId: 23,
    qualityAttempt: 2,
    pullRequest: 2,
  });
});
test("fails closed for stale source, newer failed runs, skipped/missing/duplicate jobs and foreign workflows", async () => {
  const mutations = [
    (d) => {
      d.main.object.sha = head;
    },
    (d) => {
      d.runs.push({ ...run, id: 24, conclusion: "failure" });
    },
    (d) => {
      d.runs[0].head_repository.full_name = "elsewhere/repo";
    },
    (d) => {
      d.workflow.state = "disabled_manually";
    },
    (d) => {
      d.jobs[0].conclusion = "skipped";
    },
    (d) => {
      d.jobs.pop();
    },
    (d) => {
      d.jobs.push(d.jobs[0]);
    },
    (d) => {
      d.jobs[0].head_sha = head;
    },
    (d) => {
      d.changedMain = { object: { sha: head } };
    },
    (d) => {
      d.finalRun.run_attempt = 3;
    },
  ];
  for (const mutate of mutations)
    await assert.rejects(requireReleaseChecks(sha, fixture(mutate)));
});
test("requires actual merged PR, native security publisher and successful exact-head review evidence", async () => {
  const mutations = [
    (d) => {
      d.pulls[0].merged_at = null;
    },
    (d) => {
      d.pulls[0].head.repo.full_name = "fork/repo";
    },
    (d) => {
      d.pulls.push(d.pulls[0]);
    },
    (d) => {
      d.checks[0].app.slug = "github-actions";
    },
    (d) => {
      d.checks[0].head_sha = sha;
    },
    (d) => {
      d.checks[0].conclusion = "failure";
    },
    (d) => {
      d.statuses.unshift({ ...d.statuses[0], state: "pending" });
    },
    (d) => {
      d.statuses[0].target_url =
        "https://github.com/elsewhere/repo/pull/2#review";
    },
  ];
  for (const mutate of mutations)
    await assert.rejects(requireReleaseChecks(sha, fixture(mutate)));
});
test("validates actual main release events without accepting fabricated push or untrusted workflow-run triggers", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: repo,
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    GITHUB_EVENT_NAME: "workflow_dispatch",
  };
  assert.doesNotThrow(() => validateReleaseEvent(env, { ref: "main" }, sha));
  assert.doesNotThrow(() =>
    validateReleaseEvent(env, { ref: "refs/heads/main" }, sha),
  );
  assert.throws(() =>
    validateReleaseEvent(env, { ref: "refs/tags/main" }, sha),
  );
  assert.doesNotThrow(() =>
    validateReleaseEvent(
      { ...env, GITHUB_EVENT_NAME: "workflow_run" },
      { workflow_run: run },
      sha,
    ),
  );
  assert.doesNotThrow(() => validateReleaseEvent({}, {}, sha));
  assert.throws(() =>
    validateReleaseEvent({ ...env, GITHUB_EVENT_NAME: "push" }, {}, sha),
  );
  assert.throws(() =>
    validateReleaseEvent(
      { ...env, GITHUB_REF: "refs/heads/topic" },
      { ref: "main" },
      sha,
    ),
  );
  assert.throws(() =>
    validateReleaseEvent(
      { ...env, GITHUB_EVENT_NAME: "workflow_run" },
      { workflow_run: { ...run, head_sha: head } },
      sha,
    ),
  );
  assert.throws(() =>
    validateReleaseEvent({ GITHUB_REPOSITORY: "fork/repo" }, {}, sha),
  );
});
const email = "jane.doe@example.com";
test("provider IDs used in request paths must be positive safe integers, and a bad one is never shown", async () => {
  const bad = [email, "12/../../users", 12.5, 0, -1, null];
  for (const id of bad) {
    for (const mutate of [
      (d) => {
        d.workflow.id = id;
        d.runs[0].workflow_id = id;
      },
      (d) => {
        d.runs[0].id = id;
      },
    ]) {
      await assert.rejects(
        requireReleaseChecks(sha, fixture(mutate)),
        (error) =>
          /^GitHub returned a malformed Quality (workflow|run) ID\.$/.test(
            error.message,
          ) && !error.message.includes(String(id)),
      );
    }
  }
});
test("the command takes exactly one --sha", () => {
  assert.deepEqual(releaseArguments(["--sha", sha]), { sha });
  for (const args of [
    [],
    ["--sha"],
    [sha],
    ["--sha", sha, "--unknown"],
    ["--unknown", "--sha", sha],
    ["--sha", sha, "--sha", sha],
    ["--sha", sha, "extra"],
    ["--SHA", sha],
  ]) {
    assert.throws(() => releaseArguments(args), {
      message:
        /^Usage: node scripts\/require-release-checks\.mjs --sha <full-sha> /,
    });
  }
});
test("the merged pull request number must be a positive safe integer, and a bad one is never shown", async () => {
  for (const number of ["2", email, 2.5, 0, -1, null]) {
    await assert.rejects(
      requireReleaseChecks(
        sha,
        fixture((d) => {
          d.pulls[0].number = number;
          d.statuses[0].target_url = `https://github.com/${repo}/pull/${number}#issuecomment-123`;
        }),
      ),
      (error) =>
        error.message === "GitHub returned a malformed pull request number." &&
        !error.message.includes(String(number)),
    );
  }
});
async function qualify(env, preload = [], args = []) {
  const checkout = await mkdtemp(join(tmpdir(), "release-checks-"));
  try {
    const git = (args) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          ...args,
        ],
        { cwd: checkout, encoding: "utf8" },
      );
    git(["init", "--quiet"]);
    git(["commit", "--quiet", "--allow-empty", "-m", "test"]);
    const commit = git(["rev-parse", "HEAD"]).trim();
    return spawnSync(
      process.execPath,
      [
        ...preload,
        new URL("./require-release-checks.mjs", import.meta.url).pathname,
        "--sha",
        commit,
        ...args.map((arg) => (arg === "{commit}" ? commit : arg)),
      ],
      { cwd: checkout, encoding: "utf8", timeout: 30_000, env },
    );
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
}
test("an unreadable GitHub reply fails with a message naming only the request's label", async () => {
  const body = `<html>contact ${email} {`;
  const original = { fetch: globalThis.fetch, token: process.env.GH_TOKEN };
  globalThis.fetch = async () => new Response(body, { status: 200 });
  process.env.GH_TOKEN = "test-token";
  try {
    await assert.rejects(
      githubApi(
        `/repos/${repo}/actions/workflows/${email}/runs?per_page=100`,
        "the Quality runs",
      ),
      (error) =>
        error.message ===
        "GitHub returned an unreadable response for the Quality runs.",
    );
  } finally {
    globalThis.fetch = original.fetch;
    if (original.token === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = original.token;
  }
  // The command prints that message alone, with no stack.
  const mock = `data:text/javascript,globalThis.fetch=async()=>new Response(${encodeURIComponent(JSON.stringify(body))},{status:200})`;
  const result = await qualify(
    { PATH: process.env.PATH, GH_TOKEN: "test-token" },
    ["--import", mock],
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "GitHub returned an unreadable response for the main branch.\n",
  );
});
test("an application release range loads its scope without stalling the command", async () => {
  // release-scope.mjs imports this command's module; awaiting main() at the
  // top level left that import unsettled and ended the process with exit 13.
  const mock = `data:text/javascript,globalThis.fetch=async()=>new Response("{",{status:200})`;
  const run = (app) =>
    qualify(
      { PATH: process.env.PATH, GH_TOKEN: "test-token" },
      ["--import", mock],
      ["--previous", "{commit}", "--app", app],
    );
  const known = await run("toolbar");
  assert.equal(known.status, 1);
  assert.equal(known.stdout, "");
  assert.equal(
    known.stderr,
    "GitHub returned an unreadable response for the main branch.\n",
  );
  const unknown = await run("missing-app");
  assert.equal(unknown.status, 1);
  assert.equal(unknown.stderr, "Unknown release application.\n");
});
test("the local GitHub CLI fallback discards the CLI's diagnostics and shows only a fixed message", async () => {
  const bin = await mkdtemp(join(tmpdir(), "release-checks-gh-"));
  const secret = `${email} https://private.example.invalid/x?token=1`;
  try {
    for (const [script, message] of [
      [
        `echo '${secret}' >&2\nexit 1`,
        "GitHub CLI request for the main branch failed (exit 1).\n",
      ],
      [
        `echo '{${secret}'\necho '${secret}' >&2`,
        "GitHub returned an unreadable response for the main branch.\n",
      ],
    ]) {
      await writeFile(join(bin, "gh"), `#!/bin/sh\n${script}\n`, {
        mode: 0o755,
      });
      const result = await qualify({ PATH: `${bin}:${process.env.PATH}` });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, message);
    }
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});

test("only pull requests that change application, package or release code need review evidence", async () => {
  for (const filename of [
    "apps/stay/src/app/page.tsx",
    "packages/ui/src/button.tsx",
    "products/drive/app.ts",
    "scripts/release-vercel.mjs",
    "scripts/require-release-checks.mjs",
    ".github/workflows/deploy-jp.yml",
    "AGENTS.md",
    "package.json",
    "bun.lock",
    "bunfig.toml",
    ".github/actions/setup/action.yml",
    "scripts/vercel-bun.mjs",
    "scripts/vercel-ignore-build.mjs",
    "scripts/require-no-pending-migrations.mjs",
    "deployments.json",
  ]) {
    assert.equal(
      needsReview([{ filename: "README.md" }, { filename }]),
      true,
      filename,
    );
    assert.equal(needsReview([{ filename }]), true, `${filename} alone`);
  }
  assert.equal(needsReview([]), true);
  assert.equal(
    needsReview([{ filename: "docs/new.md", status: "renamed" }]),
    true,
  );
  assert.throws(
    () => needsReview([{ filename: "" }]),
    /malformed pull request file/,
  );
  for (const filename of [
    "README.md",
    "docs/setup.md",
    ".github/workflows/quality.yml",
    "scripts/ci-scope.mjs",
    "turbo.json",
  ]) {
    assert.equal(needsReview([{ filename }]), false, filename);
  }
  assert.equal(
    needsReview([
      {
        filename: "docs/moved.md",
        previous_filename: "apps/jp/README.md",
      },
    ]),
    true,
  );
  assert.equal(
    needsReview(
      Array.from({ length: 3000 }, (_, i) => ({ filename: `docs/${i}.md` })),
    ),
    true,
  );
  assert.equal(needsReview(null), true);
  assert.throws(
    () => needsReview([{ filename: 7 }]),
    /malformed pull request file/,
  );
  const ciOnly = (d) => {
    d.files = [
      { filename: ".github/workflows/quality.yml" },
      { filename: "README.md" },
    ];
    d.statuses = [];
  };
  assert.equal(
    (await requireReleaseChecks(sha, fixture(ciOnly))).pullRequest,
    2,
  );
  const unreviewedApp = (d) => {
    d.statuses = [];
  };
  await assert.rejects(
    requireReleaseChecks(sha, fixture(unreviewedApp)),
    /independent review evidence/,
  );
  const ciOnlyFailedCodeQL = (d) => {
    ciOnly(d);
    d.checks[0].conclusion = "failure";
  };
  await assert.rejects(
    requireReleaseChecks(sha, fixture(ciOnlyFailedCodeQL)),
    /Native CodeQL/,
  );
});
