/**
 * Raises the records contract Fitness stores and serves:
 *
 *   bun run contract:raise <contract> --testflight-build <number> --production-frozen
 *
 * Run it with the production DATABASE_URL and `gh` signed in, while every
 * production promotion, rollback and alias change for the Fitness project
 * is held; `--production-frozen` says they are. Every run ends by checking
 * production against the stored contract, and says the freeze can end only
 * when production serves it. It never
 * lowers the stored contract. Before raising it, it checks that production
 * (https://fitness.bent.build) serves a deployment that understands the
 * contract, and that GitHub has a successful Deploy Fitness iOS run of a
 * main commit whose app declares it and that submitted `--testflight-build`.
 * Confirm testers can install that build first.
 *
 * In one transaction, under the lock on the stored contract, it then moves
 * the records, receipts and plan proposals to the names for the new
 * contract, leaves tombstones under the earlier names, and stores the new
 * contract. Code written for an earlier contract, in any deployment,
 * preview or build, then fails with "Fitness has been updated…" instead
 * of reading or saving records. A promotion or rollback during the raise
 * is not allowed. Afterwards, a deployment whose code doesn't support the
 * stored contract fails every load and save on the tombstones, with
 * nothing lost; deployments that support it keep serving. The command
 * samples production again after the TestFlight check and as the last
 * step before it commits, and rolls back when a sample shows a deployment
 * that doesn't support the target. A switch between deployments that
 * support it is harmless and passes those samples; a switch just before
 * the commit, or a switch and its reversal between samples, goes unseen.
 * Running it again with the stored contract as the target only confirms
 * production serves it.
 */
import { z } from "zod";
import type { Sql, TransactionSql } from "postgres";
import { fenceTables, lockBusy } from "../src/server/fence";
import { declaredContract } from "./records-contract";

const production = "https://fitness.bent.build";
const repository = "bentbrain/bent-mono";
const workflow = "deploy-fitness-ios.yml";
const contractSource = "packages/fitness-contracts/src/app.ts";

/** A refusal with the reason to show. Nothing changed. */
export class RaiseRefused extends Error {}
/** The raise committed, but production doesn't serve the new minimum. */
export class RaiseUnconfirmed extends Error {}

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
      `Name the TestFlight build that declares contract ${target} with --testflight-build, once you've confirmed testers can install it.\n${usage}`,
    );
  if (frozen === -1)
    throw new RaiseRefused(
      `Hold every production promotion, rollback and alias change for the Fitness project on Vercel until this command exits, then run it again with --production-frozen.\n${usage}`,
    );
  return { target, testflightBuild };
}

const status = z.object({
  highest: z.number().int().positive(),
  minimum: z.number().int().positive(),
  deployment: z.string().nullable().optional(),
});
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * One sample of production's `/api/contract`, answered within `timeoutMs`
 * with redirects refused: its valid reply, or why there is none.
 */
export type ProductionReading =
  | { ok: true; body: z.infer<typeof status> }
  | {
      ok: false;
      kind: "unreachable" | "redirect" | "status" | "body";
      problem: string;
    };

/**
 * Samples production's `/api/contract`. It reads the stored contract
 * without a lock, so it answers while a raise holds it.
 */
export async function readProduction(
  get: Fetch = fetch,
  timeoutMs = 5000,
): Promise<ProductionReading> {
  const url = `${production}/api/contract`;
  let response: Response;
  try {
    response = await get(url, {
      redirect: "manual",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return {
      ok: false,
      kind: "unreachable",
      problem: `Couldn't reach ${url}.`,
    };
  }
  if (response.status >= 300 && response.status < 400)
    return { ok: false, kind: "redirect", problem: `${url} redirected.` };
  if (response.status !== 200)
    return {
      ok: false,
      kind: "status",
      problem: `${url} answered ${response.status}.`,
    };
  const parsed = status.safeParse(await response.json().catch(() => null));
  return parsed.success
    ? { ok: true, body: parsed.data }
    : {
        ok: false,
        kind: "body",
        problem: `${url} didn't report its records contract.`,
      };
}

/** Refuses unless production serves a deployment that understands `target`. */
export async function checkProduction(
  target: number,
  get: Fetch = fetch,
  timeoutMs = 5000,
) {
  const reading = await readProduction(get, timeoutMs);
  if (!reading.ok)
    throw new RaiseRefused(
      {
        unreachable: `${reading.problem} Try again shortly.`,
        redirect: `${reading.problem} Check the production domain before raising the contract.`,
        status: `${reading.problem} Release a website that reports its records contract first.`,
        body: reading.problem,
      }[reading.kind],
    );
  if (reading.body.highest < target)
    throw new RaiseRefused(
      `Production understands records contract ${reading.body.highest}. Release a website that understands ${target} first.`,
    );
  return reading.body;
}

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
      : `GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract ${target}. Release that build to TestFlight first.`,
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
          `The stored contract or the records tables stayed in use through ${attempts} attempts, so nothing changed. Run it again when Fitness is quieter.`,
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
        throw new RaiseRefused(
          "The database has no stored records contract. Apply schema.sql with bun run db:migrate first.",
        );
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
        throw new RaiseRefused(
          "The database has no stored records contract. Apply schema.sql with bun run db:migrate first.",
        );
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

/**
 * Throws `RaiseUnconfirmed`, after `lines`, unless production serves
 * `contract` as its minimum. Passes the one sample it takes to `seen`.
 */
async function confirmServed(
  contract: number,
  lines: string[],
  get: Fetch | undefined,
  seen: (reading: ProductionReading) => void = () => undefined,
) {
  const reading = await readProduction(get);
  seen(reading);
  const served = reading.ok ? reading.body : undefined;
  if (served?.minimum === contract) return;
  throw new RaiseUnconfirmed(
    [
      ...lines,
      `https://fitness.bent.build doesn't serve records contract ${contract}${served ? `; it reports ${served.minimum}` : ""}. Until a deployment that does is promoted, deployments from before the raise fail every load and save with "Fitness has been updated…", and nothing is lost.`,
    ].join("\n"),
  );
}

/** Checks production and TestFlight, then raises the stored contract. */
export async function raiseContract(
  sql: Sql,
  args: readonly string[],
  checks: {
    get?: Fetch;
    gh?: Gh;
    retry?: RaiseRetry;
    /** Receives the sample production confirmed the stored contract with. */
    confirmed?: (reading: ProductionReading) => void;
  } = {},
) {
  const { target, testflightBuild } = raiseArguments(args);
  const stored = await storedContract(sql, checks.retry);
  if (stored >= target) {
    const unchanged = `Fitness already stores records contract ${stored}. Nothing changed.`;
    await confirmServed(stored, [unchanged], checks.get, checks.confirmed);
    return `${unchanged}\nhttps://fitness.bent.build serves records contract ${stored} and up.`;
  }
  const served = await checkProduction(target, checks.get);
  const build = await checkTestFlight(target, testflightBuild, checks.gh);
  // Production may have switched to a deployment that doesn't support the
  // target while GitHub was checked, or may before the raise commits.
  await checkProduction(target, checks.get);
  const raised = await raiseStored(
    sql,
    target,
    testflightBuild,
    checks.retry,
    async () => {
      try {
        await checkProduction(target, checks.get);
      } catch (error) {
        throw error instanceof RaiseRefused
          ? new RaiseRefused(
              `${error.message} Checked with the raise ready to commit, so nothing changed.`,
            )
          : error;
      }
    },
  );
  if (raised.after === raised.before) {
    const unchanged = `Fitness already stores records contract ${raised.before}. Nothing changed.`;
    await confirmServed(
      raised.before,
      [unchanged],
      checks.get,
      checks.confirmed,
    );
    return `${unchanged}\nhttps://fitness.bent.build serves records contract ${raised.before} and up.`;
  }
  const lines = [
    `Raised the records contract from ${raised.before} to ${raised.after}.`,
    `Production understands ${served.highest}. TestFlight build ${testflightBuild} comes from ${build.sha} (${build.url}).`,
  ];
  await confirmServed(raised.after, lines, checks.get, checks.confirmed);
  lines.push(
    `https://fitness.bent.build now serves records contract ${raised.after} and up.`,
    'Deployments from before the raise now refuse records with "Fitness has been updated…". Release forward rather than rolling back to one.',
  );
  return lines.join("\n");
}

/**
 * What to do about the production freeze, from the stored contract
 * (undefined when it couldn't be read) and one sample of production:
 * end it when production serves the stored contract; keep it and release
 * forward when production answers with code that doesn't; otherwise keep
 * it and check, since what production serves is unknown.
 */
export function freezeAdvice(
  stored: number | undefined,
  reading: ProductionReading | undefined,
) {
  const check =
    "Keep the production freeze, and check fitness_records_contract in the production database, https://fitness.bent.build/api/contract and production's database access before promoting anything.";
  if (stored === undefined)
    return {
      ends: false,
      text: `Couldn't read the stored records contract. ${check}`,
    };
  if (!reading?.ok)
    return {
      ends: false,
      text: `Fitness stores records contract ${stored}, and what https://fitness.bent.build serves is unknown${reading ? `: ${reading.problem}` : "."} ${check}`,
    };
  const { minimum, highest } = reading.body;
  if (minimum === stored && highest >= stored)
    return {
      ends: true,
      text: `https://fitness.bent.build serves records contract ${stored}, the one Fitness stores, so the production freeze can end now.`,
    };
  if (minimum < stored || highest < stored)
    return {
      ends: false,
      text: `Fitness stores records contract ${stored}, and https://fitness.bent.build runs code that doesn't serve it: it reports minimum ${minimum} and highest ${highest}. Keep the production freeze. Promote a deployment built from current main through the guarded release route, which the freeze allows, then run bun run contract:raise ${stored} --testflight-build <number> --production-frozen to confirm. End the freeze only once that run confirms it.`,
    };
  return {
    ends: false,
    text: `Fitness stores records contract ${stored}, and https://fitness.bent.build reports minimum ${minimum}, so it may read another database. ${check}`,
  };
}

/**
 * Runs the raise and reports it through `out` and `err`. Every run ends
 * with `freezeAdvice` from the stored contract and one sample of
 * production: the one the run confirmed the stored contract with, or else
 * one taken at the end. Returns the exit code: 0 when the run succeeded
 * and the freeze can end, 1 otherwise.
 */
export async function runRaise(
  sql: Sql,
  args: readonly string[],
  checks: Omit<
    NonNullable<Parameters<typeof raiseContract>[2]>,
    "confirmed"
  > = {},
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
) {
  let succeeded = false;
  let unexpected: unknown;
  let reading: ProductionReading | undefined;
  try {
    out(
      await raiseContract(sql, args, {
        ...checks,
        confirmed: (sample) => void (reading = sample),
      }),
    );
    succeeded = true;
  } catch (error) {
    if (error instanceof RaiseRefused || error instanceof RaiseUnconfirmed)
      err(error.message);
    else {
      err("The raise stopped unexpectedly.");
      unexpected = error;
    }
  }
  let stored: number | undefined;
  try {
    const [row] =
      await sql`SELECT contract FROM fitness_records_contract WHERE singleton`;
    stored = storedRow.parse(row).contract;
  } catch {
    stored = undefined;
  }
  if (stored !== undefined && !reading)
    reading = await readProduction(checks.get);
  const advice = freezeAdvice(stored, reading);
  (advice.ends ? out : err)(advice.text);
  if (unexpected) throw unexpected;
  return succeeded && advice.ends ? 0 : 1;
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
