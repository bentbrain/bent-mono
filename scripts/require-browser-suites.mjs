import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RETRY_DELAYS_MS = [5_000, 10_000];

/** Runs a read, retrying after a failure with growing pauses. */
export function withRetries(
  read,
  delays = RETRY_DELAYS_MS,
  pause = (ms) =>
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return read();
    } catch (error) {
      if (attempt >= delays.length) throw error;
      pause(delays[attempt]);
    }
  }
}

function ghJson(path, environment, paginate = false) {
  return JSON.parse(
    execFileSync(
      "gh",
      ["api", ...(paginate ? ["--paginate", "--slurp"] : []), path],
      {
        encoding: "utf8",
        env: environment,
        timeout: 15_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    ),
  );
}

// GitHub's run jobs endpoint answers HTTP 502 for some large runs, so read
// the run's check suite instead. `filter=latest` keeps each job's newest
// attempt, and each check run's details URL names the run it belongs to.
export function workflowJobs(environment) {
  const repository = environment.GITHUB_REPOSITORY;
  const run = environment.GITHUB_RUN_ID;
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") ||
    !/^[1-9]\d*$/.test(run ?? "")
  )
    throw new Error("Browser validation requires a GitHub Actions run.");
  return withRetries(() => {
    const suite = ghJson(
      `/repos/${repository}/actions/runs/${run}`,
      environment,
    )?.check_suite_id;
    if (!Number.isSafeInteger(suite) || suite <= 0)
      throw new Error("Invalid GitHub Actions run response.");
    const pages = ghJson(
      `/repos/${repository}/check-suites/${suite}/check-runs?filter=latest&per_page=100`,
      environment,
      true,
    );
    if (
      !Array.isArray(pages) ||
      !pages.every((page) => Array.isArray(page?.check_runs))
    )
      throw new Error("Invalid GitHub check run response.");
    return pages.flatMap((page) =>
      page.check_runs.map((check) => ({
        name: check?.name,
        status: check?.status,
        conclusion: check?.conclusion,
        run_id:
          /\/actions\/runs\/([1-9]\d*)\/job\/\d+$/.exec(
            check?.details_url ?? "",
          )?.[1] ?? null,
      })),
    );
  });
}

export function requireBrowserSuites(environment, readJobs = workflowJobs) {
  const {
    SCOPE_RESULT,
    HAS_WORK,
    BROWSER_MATRIX,
    SUITE_RESULT,
    GITHUB_RUN_ID,
  } = environment;
  if (SCOPE_RESULT !== "success")
    throw new Error(`Browser selection ended with ${SCOPE_RESULT}.`);

  const { include } = JSON.parse(BROWSER_MATRIX);
  if (!Array.isArray(include)) throw new Error("Invalid browser matrix.");
  const names = include.map((entry) => entry?.name);
  if (
    names.some(
      (name) => typeof name !== "string" || !name.startsWith("Browser "),
    ) ||
    new Set(names).size !== names.length
  ) {
    throw new Error("Invalid browser job names.");
  }
  if (names.length === 0 && HAS_WORK === "false" && SUITE_RESULT === "skipped")
    return "No browser suites selected.";
  if (!names.length || HAS_WORK !== "true" || SUITE_RESULT !== "success") {
    throw new Error(
      `Browser validation incomplete (work=${HAS_WORK}, suites=${SUITE_RESULT}).`,
    );
  }

  // A successful matrix result can omit a cancelled runner. Check each job
  // in the current run before reporting success to branch protection.
  const jobs = readJobs(environment);
  for (const name of names) {
    const matches = jobs.filter((job) => job?.name === name);
    if (matches.length !== 1)
      throw new Error(
        `Expected one result for ${name}, found ${matches.length}.`,
      );
    const [job] = matches;
    if (
      String(job.run_id) !== GITHUB_RUN_ID ||
      job.status !== "completed" ||
      job.conclusion !== "success"
    ) {
      throw new Error(
        `${name} did not pass (${job.status}, ${job.conclusion}).`,
      );
    }
  }
  return `All ${names.length} selected browser jobs passed.`;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  console.log(requireBrowserSuites(process.env));
}
