/**
 * Raises the records contract Fitness stores and serves:
 *
 *   bun run contract:raise <contract> --testflight-build <number> --production-frozen
 *
 * Run it with the production DATABASE_URL and `gh` signed in, during the
 * production freeze apps/fitness/README.md describes. It prints only what
 * it observed, in order, and ends with a pointer to that README section,
 * which says what to do next from those facts and the exit code.
 *
 * The whole run holds a session-level advisory lock, so no other raise can
 * change the stored contract during it. It never lowers the stored
 * contract. Before raising it, it samples production's /api/contract and
 * checks that GitHub has a successful Deploy Fitness iOS run of a main
 * commit whose app declares the contract and that submitted
 * `--testflight-build`. It samples production again after that and as the
 * last step before it commits, with every lock held, and rolls back when a
 * sample shows production doesn't understand the target.
 *
 * In one transaction, under the lock on the stored contract, it moves the
 * records, receipts and plan proposals to the names for the new contract,
 * leaves tombstones under the earlier names, and stores the new contract.
 * Code that doesn't support the new contract, in any deployment, preview
 * or build, then fails with "Fitness has been updated…" instead of reading
 * or saving records.
 *
 * It exits 0 only when, at the end, the stored contract is the target and
 * a fresh sample of production, taken after all database work, shows that
 * minimum. Running it again with the stored contract as the target changes
 * nothing and takes that sample.
 */
import { z } from "zod";
import type { Sql, TransactionSql } from "postgres";
import { fenceTables, lockBusy } from "../src/server/fence";
import { declaredContract, sampleContract } from "./records-contract";
import type { ContractSample } from "./records-contract";

const production = "https://fitness.bent.build";
const repository = "bentbrain/bent-mono";
const workflow = "deploy-fitness-ios.yml";
const contractSource = "packages/fitness-contracts/src/app.ts";

/** A refusal, with the fact that caused it. Nothing changed. */
export class RaiseRefused extends Error {}

const positive = (value: string | undefined) => {
  const number = Number(value);
  return value && /^\d+$/.test(value) && Number.isSafeInteger(number)
    ? number
    : undefined;
};

const usage =
  "Usage: bun run contract:raise <contract> --testflight-build <number> --production-frozen";

/** The contract and the TestFlight build, from the arguments. */
export function raiseArguments(args: readonly string[]) {
  const rest = [...args];
  const frozen = rest.indexOf("--production-frozen");
  if (frozen !== -1) rest.splice(frozen, 1);
  let build: string | undefined;
  const at = rest.indexOf("--testflight-build");
  if (at !== -1) {
    build = rest[at + 1] ?? "";
    rest.splice(at, 2);
  }
  const [value, ...extra] = rest;
  const target = positive(value);
  if (!target || target < 2 || extra.length) throw new RaiseRefused(usage);
  const testflightBuild = positive(build);
  if (!testflightBuild)
    throw new RaiseRefused(
      `--testflight-build is missing or isn't a whole number.\n${usage}`,
    );
  if (frozen === -1)
    throw new RaiseRefused(`--production-frozen is missing.\n${usage}`);
  return { target, testflightBuild };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

type Gh = (path: string, raw?: boolean) => Promise<string>;
const runs = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number(),
      head_sha: z.string().regex(/^[0-9a-f]{40}$/),
      head_branch: z.string().nullable(),
      event: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      html_url: z.string(),
    }),
  ),
});
const comparison = z.object({ status: z.string() });

const jobs = z.object({
  jobs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      conclusion: z.string().nullable(),
      steps: z
        .array(
          z.object({ name: z.string(), conclusion: z.string().nullable() }),
        )
        .default([]),
    }),
  ),
});
const built = z.object({
  status: z.literal("built"),
  version: z.string(),
  buildNumber: z.string(),
});
/**
 * The build number a Deploy Fitness iOS job log reports. The step that
 * verifies the signed archive is the only one that prints
 * `{"status":"built", ..., "buildNumber"}`; a log with none, or with two
 * different build numbers, reads as no build.
 */
export function loggedBuild(log: string) {
  const found = new Set<string>();
  for (const line of log.split(/\r?\n/)) {
    const json = /^\S+ (\{"status":"built".*\})$/.exec(line)?.[1];
    if (!json) continue;
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      continue;
    }
    const parsed = built.safeParse(value);
    if (parsed.success) found.add(parsed.data.buildNumber);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/**
 * The successful Deploy Fitness iOS run of a main commit whose app
 * declares `target` or newer and that submitted TestFlight build
 * `buildNumber`. Refuses when there is none.
 */
export async function checkTestFlight(
  target: number,
  buildNumber: number,
  gh: Gh = githubApi,
) {
  const listed = runs.parse(
    JSON.parse(
      await gh(
        `repos/${repository}/actions/workflows/${workflow}/runs?branch=main&event=workflow_dispatch&status=success&per_page=100`,
      ),
    ),
  );
  const submitted: string[] = [];
  for (const run of listed.workflow_runs) {
    if (
      run.head_branch !== "main" ||
      run.event !== "workflow_dispatch" ||
      run.status !== "completed" ||
      run.conclusion !== "success"
    )
      continue;
    // Commits from before the file existed declare nothing.
    const source = await gh(
      `repos/${repository}/contents/${contractSource}?ref=${run.head_sha}`,
      true,
    ).catch(() => "");
    if ((declaredContract(source) ?? 0) < target) continue;
    // The commit is main's or one before it.
    const compared = comparison.parse(
      JSON.parse(
        await gh(`repos/${repository}/compare/${run.head_sha}...main`),
      ),
    );
    if (compared.status !== "identical" && compared.status !== "ahead")
      continue;
    const job = jobs
      .parse(
        JSON.parse(await gh(`repos/${repository}/actions/runs/${run.id}/jobs`)),
      )
      .jobs.find(
        (item) =>
          item.name === "release" &&
          item.conclusion === "success" &&
          item.steps.some(
            (step) =>
              step.name === "Submit the build to TestFlight" &&
              step.conclusion === "success",
          ),
      );
    if (!job) continue;
    const logged = loggedBuild(
      await gh(`repos/${repository}/actions/jobs/${job.id}/logs`, true),
    );
    if (logged === undefined) continue;
    if (logged !== String(buildNumber)) {
      submitted.push(logged);
      continue;
    }
    return { sha: run.head_sha, url: run.html_url };
  }
  throw new RaiseRefused(
    submitted.length
      ? `TestFlight build ${buildNumber} isn't one a successful Deploy Fitness iOS run submitted for records contract ${target}. Those runs submitted ${submitted.join(", ")}.`
      : `GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract ${target}.`,
  );
}

async function githubApi(path: string, raw = false) {
  const child = Bun.spawn(
    [
      "gh",
      "api",
      ...(raw ? ["-H", "Accept: application/vnd.github.raw+json"] : []),
      path,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0)
    throw new RaiseRefused(`gh api ${path} failed: ${err.trim() || code}`);
  return out;
}

const storedRow = z.object({ contract: z.number().int().positive() });

/** The stored records contract. Refuses when schema.sql hasn't been applied. */
type RaiseRetry = {
  attempts?: number;
  wait?: (ms: number) => Promise<void>;
  /** How long any statement waits for a lock before the attempt rolls back. */
  lockTimeoutMs?: number;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `work` in a transaction whose statements each wait at most
 * `lockTimeoutMs` for a lock. While locks stay busy, the transaction rolls
 * back and runs again after a growing pause, up to `attempts` times.
 */
async function withLockRetry<T>(
  sql: Sql,
  work: (tx: TransactionSql) => Promise<T>,
  { attempts = 40, wait = sleep, lockTimeoutMs = 2000 }: RaiseRetry = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await sql.begin(async (tx) => {
        await tx.unsafe(
          `SET LOCAL lock_timeout = '${Math.max(1, Math.floor(lockTimeoutMs))}ms'`,
        );
        return work(tx);
      })) as T;
    } catch (error) {
      // A load or save held the stored contract, or earlier code was using
      // the tables. The transaction rolled back, so try again shortly.
      if (!lockBusy(error)) throw error;
      if (attempt >= attempts)
        throw new RaiseRefused(
          `The stored contract or the records tables stayed in use through ${attempts} attempts. Nothing changed.`,
        );
      await wait(Math.min(2000, 25 * 2 ** attempt) * (0.5 + Math.random() / 2));
    }
  }
}

/** The stored records contract. Refuses when schema.sql hasn't been applied. */
export async function storedContract(sql: Sql, retry: RaiseRetry = {}) {
  return withLockRetry(
    sql,
    async (tx) => {
      const [row] =
        await tx`SELECT contract FROM fitness_records_contract WHERE singleton`;
      if (!row)
        throw new RaiseRefused("The database has no stored records contract.");
      return storedRow.parse(row).contract;
    },
    retry,
  );
}

/**
 * Stores `target` as the records contract unless the stored one is already
 * that or higher, in one transaction. It takes the lock on the stored
 * contract first, without waiting, and holds new loads and saves until it
 * commits. It then moves the fenced tables to
 * their names for `target`, leaving tombstones under the earlier names,
 * and writes the new contract. Every statement waits at most
 * `lockTimeoutMs` for a lock; while the stored contract or the tables stay
 * busy, the transaction rolls back and runs again after a growing pause,
 * up to `attempts` times. With every lock held, `beforeCommit` runs last;
 * when it throws, the transaction rolls back with nothing changed.
 */
export async function raiseStored(
  sql: Sql,
  target: number,
  testflightBuild: number | null,
  retry: RaiseRetry = {},
  beforeCommit: () => Promise<unknown> = () => Promise.resolve(),
) {
  return withLockRetry(
    sql,
    async (tx) => {
      const [row] =
        // Without waiting: a load or save holding the stored contract
        // makes this attempt roll back and the next one try again.
        await tx`SELECT contract FROM fitness_records_contract WHERE singleton FOR UPDATE NOWAIT`;
      if (!row)
        throw new RaiseRefused("The database has no stored records contract.");
      const before = storedRow.parse(row).contract;
      if (before >= target) return { before, after: before };
      await fenceTables(tx, before, target);
      await tx`UPDATE fitness_records_contract SET contract=${target}, testflight_build=${testflightBuild}, raised_at=now() WHERE singleton AND contract < ${target}`;
      await beforeCommit();
      return { before, after: target };
    },
    retry,
  );
}

/** The line every run ends with. */
export const nextSteps =
  "See apps/fitness/README.md, Raising the records contract, for what to do next.";
/** The session-level advisory lock every raise holds for its whole run. */
const raiseLock = "fitness:records-contract-raise";

/** What a sample of production showed, as a fact. */
function sampled(sample: ContractSample) {
  return sample.ok
    ? `${production}/api/contract reports minimum ${sample.range.minimum} and highest ${sample.range.highest}.`
    : sample.fact;
}
const understands = (sample: ContractSample, target: number) =>
  sample.ok && sample.range.highest >= target;

type Checks = { get?: Fetch; gh?: Gh; retry?: RaiseRetry };

/**
 * The raise itself, under the advisory lock: checks production and
 * TestFlight, then raises the stored contract, saying each fact. Throws
 * `RaiseRefused` when a check refuses.
 */
async function raiseUnderLock(
  sql: Sql,
  target: number,
  testflightBuild: number,
  checks: Checks,
  say: (line: string) => void,
) {
  const stored = await storedContract(sql, checks.retry);
  say(`Fitness stores records contract ${stored}.`);
  if (stored >= target) return say("Nothing changed.");
  const sample = async () => {
    const result = await sampleContract(production, checks.get);
    say(sampled(result));
    return understands(result, target);
  };
  if (!(await sample())) return say("Nothing changed.");
  const build = await checkTestFlight(target, testflightBuild, checks.gh);
  say(
    `TestFlight build ${testflightBuild} comes from ${build.sha} (${build.url}).`,
  );
  if (!(await sample())) return say("Nothing changed.");
  const raised = await raiseStored(
    sql,
    target,
    testflightBuild,
    checks.retry,
    async () => {
      if (!(await sample()))
        throw new RaiseRefused(
          "That sample was taken with the raise ready to commit. Nothing changed.",
        );
    },
  );
  say(
    raised.after === raised.before
      ? `Fitness already stored records contract ${raised.before}. Nothing changed.`
      : `Raised the stored records contract from ${raised.before} to ${raised.after}.`,
  );
}

/**
 * Runs the raise, saying each fact it observes in order, then `nextSteps`.
 * Returns the exit code: 0 only when, at the end, the stored contract is
 * the target and a fresh sample of production, taken after all database
 * work while the advisory lock is held, shows that minimum.
 */
export async function runRaise(
  sql: Sql,
  args: readonly string[],
  checks: Checks = {},
  say: (line: string) => void = console.log,
) {
  let code = 1;
  try {
    code = await raiseRun(sql, args, checks, say);
  } catch (error) {
    say(
      `The raise stopped with an error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  say(nextSteps);
  return code;
}

async function raiseRun(
  sql: Sql,
  args: readonly string[],
  checks: Checks,
  say: (line: string) => void,
) {
  let target: number;
  let testflightBuild: number;
  try {
    ({ target, testflightBuild } = raiseArguments(args));
  } catch (error) {
    if (!(error instanceof RaiseRefused)) throw error;
    say(error.message);
    return 1;
  }
  let session: Awaited<ReturnType<Sql["reserve"]>>;
  try {
    session = await sql.reserve();
  } catch {
    say("The database didn't answer.");
    return 1;
  }
  try {
    const [lock] =
      await session`SELECT pg_try_advisory_lock(hashtext(${raiseLock})) AS held`;
    if (lock?.held !== true) {
      say("Another contract raise holds the raise lock. Nothing changed.");
      return 1;
    }
    try {
      try {
        await raiseUnderLock(sql, target, testflightBuild, checks, say);
      } catch (error) {
        if (!(error instanceof RaiseRefused)) throw error;
        say(error.message);
      }
      // Every database step is done; this sample alone decides the exit code.
      let stored: number | undefined;
      try {
        stored = await storedContract(sql, checks.retry);
        say(`Fitness stores records contract ${stored}.`);
      } catch {
        say("The stored records contract couldn't be read.");
      }
      const last = await sampleContract(production, checks.get);
      say(sampled(last));
      return stored === target && last.ok && last.range.minimum === target
        ? 0
        : 1;
    } finally {
      await session`SELECT pg_advisory_unlock(hashtext(${raiseLock}))`;
    }
  } finally {
    session.release();
  }
}

if (import.meta.main) {
  if (!process.env.DATABASE_URL)
    throw new Error("Set the production DATABASE_URL.");
  const { database } = await import("../src/server/db");
  const sql = database();
  try {
    process.exitCode = await runRaise(sql, process.argv.slice(2));
  } finally {
    await sql.end();
  }
}
