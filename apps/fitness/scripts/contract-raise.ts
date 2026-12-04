/**
 * Raises the records contract Fitness stores and serves:
 *
 *   bun run contract:raise <contract> --testflight-build <number>
 *
 * Run it with the production DATABASE_URL, FITNESS_DATABASE_SCHEMA as
 * production sets it and `gh` signed in. It prints only what it observed,
 * in order, and ends with a pointer to "Raising the records contract" in
 * apps/fitness/README.md, which says what to do next from those facts and
 * the exit code.
 *
 * Before raising, it stores a fresh check value in the contract row,
 * samples production's /api/contract and checks that GitHub has a
 * successful Deploy Fitness iOS run of a main commit whose app declares
 * the contract and that submitted `--testflight-build`. A sample counts
 * only when production reads this database, by the identity `database_id`
 * the contract row holds, in this command's schema, reports this run's
 * check value, understands the target and serves the stored contract as
 * its minimum.
 *
 * The raise is one transaction. It takes the stored contract with FOR
 * UPDATE NOWAIT and decides from the value it reads under that lock, so it
 * never lowers it and concurrent runs raise it once. It checks that the
 * write guard is installed and enabled on every guarded table, locks those
 * tables against writes, stores the new contract with the TestFlight build
 * and the time, and proves the guard: with an older contract declared,
 * a write that changes no rows fails on each table. It samples production
 * once more, then commits. From then on, code that declares an older
 * contract, or none, can't change the records.
 *
 * After all database work it reads the stored contract, checks that no
 * other raise holds it, samples production and reads the stored contract
 * again. It exits 0 only when both reads are the target and the sample
 * reads this database and reports the target as its minimum. Running it
 * again with the stored contract as the target changes nothing and takes
 * those reads and that sample.
 */
import { z } from "zod";
import type { TransactionSql } from "postgres";
import { relation, relationName, type Pool } from "../src/server/db";
import { contractGuardState, guardedTables } from "../src/server/tables";
import {
  declaredContract,
  fitnessProduction,
  sampleContract,
} from "./records-contract";
import type { ContractRange } from "./records-contract";

const production = fitnessProduction;
const repository = "bentbrain/bent-mono";
const workflow = "deploy-fitness-ios.yml";
/**
 * The Deploy Fitness iOS job that verifies the archive and submits it:
 * `submit`, or `release` in runs from before the build moved to its own job.
 */
const submitJobs = new Set(["submit", "release"]);
const contractSource = "packages/fitness-contracts/src/app.ts";

/** A refusal, with the fact that caused it. The stored contract is unchanged. */
export class RaiseRefused extends Error {}

const positive = (value: string | undefined) => {
  const number = Number(value);
  return value && /^\d+$/.test(value) && Number.isSafeInteger(number)
    ? number
    : undefined;
};

const usage =
  "Usage: bun run contract:raise <contract> --testflight-build <number>";

/** The contract and the TestFlight build, from the arguments. */
export function raiseArguments(args: readonly string[]) {
  const rest = [...args];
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
  return { target, testflightBuild };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

type Gh = (path: string, raw?: boolean) => Promise<string>;
const runs = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number().int().positive(),
      head_sha: z.string().regex(/^[0-9a-f]{40}$/),
      head_branch: z.string().nullable(),
      event: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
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
  // Only a build number is printed; anything else reads as no build.
  buildNumber: z.string().regex(/^\d{1,6}$/),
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
          submitJobs.has(item.name) &&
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
    // The link is built from the run's number, never taken from a reply.
    return {
      sha: run.head_sha,
      url: `https://github.com/${repository}/actions/runs/${run.id}`,
    };
  }
  throw new RaiseRefused(
    submitted.length
      ? `TestFlight build ${buildNumber} isn't one a successful Deploy Fitness iOS run submitted for records contract ${target}. Those runs submitted ${submitted.join(", ")}.`
      : `GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract ${target}.`,
  );
}

/**
 * Settings that make `gh` or git print request details, such as signed
 * URLs, or send its requests to another GitHub host.
 */
const debugVariable =
  /^(GH_DEBUG|DEBUG|GIT_TRACE.*|GIT_CURL_VERBOSE|GH_HOST|GH_REPO|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GITHUB_API_URL|GITHUB_SERVER_URL)$/;

const testFlightLogPath =
  /^repos\/bentbrain\/bent-mono\/actions\/jobs\/\d+\/logs$/;
const githubLogStorage =
  /^(productionresultssa\d+\.blob\.core\.windows\.net|results-receiver\.actions\.githubusercontent\.com)$/;

async function testFlightLog(
  path: string,
  token: string,
  timeout: number,
  fetcher: (url: string, init: BunFetchRequestInit) => Promise<Response>,
) {
  const signal = AbortSignal.timeout(timeout);
  try {
    // Request the download link from GitHub, then fetch the log without the token.
    const request = await fetcher(`https://api.github.com/${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      redirect: "manual",
      signal,
      verbose: false,
    });
    if (request.status !== 302)
      throw new RaiseRefused(
        `GitHub returned HTTP ${request.status} for the TestFlight job log.`,
      );
    const location = URL.parse(request.headers.get("location") ?? "");
    if (
      location?.protocol !== "https:" ||
      location.username ||
      location.password ||
      location.port ||
      !githubLogStorage.test(location.hostname)
    )
      throw new RaiseRefused(
        "GitHub returned an invalid TestFlight job log link.",
      );
    const log = await fetcher(location.href, {
      redirect: "error",
      signal,
      verbose: false,
    });
    if (!log.ok)
      throw new RaiseRefused(
        `TestFlight job log storage returned HTTP ${log.status}.`,
      );
    return await log.text();
  } catch (error) {
    if (error instanceof RaiseRefused) throw error;
    // Transport errors can include the signed download link.
    throw new RaiseRefused(
      "Couldn't download the TestFlight job log from GitHub.",
    );
  }
}

/**
 * Requests GitHub evidence. On Actions, download TestFlight job logs via
 * their signed links. Other requests use `gh api` without debug or host
 * settings and report its exit code on failure.
 */
export async function githubApi(
  path: string,
  raw = false,
  timeout?: number,
  fetcher: Fetch = fetch,
) {
  const token = process.env.GH_TOKEN;
  if (raw && token && testFlightLogPath.test(path))
    return testFlightLog(path, token, timeout ?? 30_000, fetcher);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !debugVariable.test(name)),
  );
  const child = Bun.spawn(
    [
      "gh",
      "api",
      "--hostname",
      "github.com",
      ...(raw ? ["-H", "Accept: application/vnd.github.raw+json"] : []),
      path,
    ],
    { stdout: "pipe", stderr: "ignore", env, timeout },
  );
  const [out, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  if (code !== 0)
    throw new RaiseRefused(
      `GitHub didn't answer a TestFlight run check (gh exited ${code}).`,
    );
  return out;
}

/** Rechecks the GitHub release SHA with the database transaction ready to commit. */
export async function requireCurrentReleaseMain(
  sha: string,
  gh: Gh = (path) => githubApi(path, false, 5000),
) {
  if (!/^[a-f0-9]{40}$/.test(sha))
    throw new RaiseRefused("Pass the verified full main commit SHA.");
  const main = z
    .object({ object: z.object({ sha: z.string() }) })
    .safeParse(JSON.parse(await gh(`repos/${repository}/git/ref/heads/main`)));
  if (!main.success || main.data.object.sha !== sha)
    throw new RaiseRefused(
      "The release source is no longer current main. The database operation was rolled back.",
    );
}

const storedRow = z.object({
  contract: z.number().int().positive(),
  database_id: z.string(),
});

/** The stored records contract. Refuses when schema.sql hasn't been applied. */
type RaiseRetry = {
  attempts?: number;
  wait?: (ms: number) => Promise<void>;
  /** How long any statement waits for a lock before the attempt rolls back. */
  lockTimeoutMs?: number;
};
/**
 * Whether `error` is lock contention a later attempt can get past:
 * PostgreSQL's lock_not_available, deadlock_detected, or a statement or
 * lock timeout (query_canceled).
 */
export function lockBusy(error: unknown) {
  const code =
    error && typeof error === "object" ? Reflect.get(error, "code") : null;
  return code === "55P03" || code === "40P01" || code === "57014";
}
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `work` in a transaction whose statements each wait at most
 * `lockTimeoutMs` for a lock. While locks stay busy, the transaction rolls
 * back and runs again after a growing pause, up to `attempts` times.
 */
async function withLockRetry<T>(
  pool: Pool,
  work: (tx: TransactionSql) => Promise<T>,
  { attempts = 40, wait = sleep, lockTimeoutMs = 2000 }: RaiseRetry = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await pool.transaction(async (tx) => {
        await tx.unsafe(
          `SET LOCAL lock_timeout = '${Math.max(1, Math.floor(lockTimeoutMs))}ms'`,
        );
        return work(tx);
      });
    } catch (error) {
      // A load or save held the stored contract or was writing a guarded
      // table. The transaction rolled back, so try again shortly.
      if (!lockBusy(error)) throw error;
      if (attempt >= attempts)
        throw new RaiseRefused(
          `The stored contract or the records tables stayed in use through ${attempts} attempts. The stored contract is unchanged.`,
        );
      await wait(Math.min(2000, 25 * 2 ** attempt) * (0.5 + Math.random() / 2));
    }
  }
}

/**
 * The stored records contract, the database's identity and Fitness's
 * schema (FITNESS_DATABASE_SCHEMA), which holds them. Refuses when
 * schema.sql hasn't been applied.
 */
export async function storedContract(pool: Pool, retry: RaiseRetry = {}) {
  return withLockRetry(
    pool,
    async (tx) => {
      const [row] =
        await tx`SELECT contract, database_id FROM ${relation(tx, "fitness_records_contract")} WHERE singleton`;
      if (!row)
        throw new RaiseRefused("The database has no stored records contract.");
      const parsed = storedRow.parse(row);
      return {
        contract: parsed.contract,
        database: parsed.database_id,
        schema: pool.schema,
      };
    },
    retry,
  );
}

/**
 * Whether the role this command connects as can raise the contract: it
 * must update the stored contract and write the guarded tables, which it
 * locks against other writers and proves the guard on.
 */
async function canRaise(pool: Pool, retry: RaiseRetry = {}) {
  return withLockRetry(
    pool,
    async (tx) => {
      const [row] = await tx`
        SELECT has_schema_privilege(current_user, n.oid, 'CREATE')
          AND has_schema_privilege(current_user, n.oid, 'USAGE')
          AND NOT EXISTS (
            SELECT 1 FROM pg_class c
            WHERE c.relnamespace = n.oid
              AND (c.relname = ANY(${["fitness_records_contract", ...guardedTables]}::text[])
                OR c.relname ~ '^fitness_(records|operations|plan_proposals)_c[0-9]+$')
              AND (
                NOT pg_has_role(current_user, c.relowner, 'USAGE')
                OR NOT has_table_privilege(current_user, c.oid, 'SELECT')
                OR (c.relname ~ '^fitness_(records|operations|plan_proposals)_c[0-9]+$'
                  AND NOT has_table_privilege(current_user, c.oid, 'TRIGGER'))
                OR (c.relname = ${"fitness_records_contract"}
                  AND NOT has_table_privilege(current_user, c.oid, 'UPDATE'))
                OR (c.relname = ANY(${[...guardedTables]}::text[]) AND (
                  NOT has_table_privilege(current_user, c.oid, 'INSERT')
                  OR NOT has_table_privilege(current_user, c.oid, 'UPDATE')
                  OR NOT has_table_privilege(current_user, c.oid, 'DELETE')
                ))
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM pg_proc p
            WHERE p.pronamespace = n.oid
              AND (p.proname IN ('fitness_contract_floor', 'fitness_reserve_renamed', 'fitness_refuse_renamed')
                OR p.proname ~ '^fitness_(records|operations|plan_proposals)_c[0-9]+_refuse$')
              AND (NOT pg_has_role(current_user, p.proowner, 'USAGE')
                OR NOT has_function_privilege(current_user, p.oid, 'EXECUTE'))
          ) AS granted
        FROM pg_namespace n WHERE n.nspname = ${pool.schema}`;
      return row?.granted === true;
    },
    retry,
  );
}

/**
 * Stores `nonce` as this run's raise nonce, in a short transaction of its
 * own, so production's /api/contract can show it reads this very row.
 */
export async function storeNonce(
  pool: Pool,
  nonce: string,
  retry: RaiseRetry = {},
) {
  await withLockRetry(
    pool,
    async (tx) => {
      const rows =
        await tx`UPDATE ${relation(tx, "fitness_records_contract")} SET raise_nonce=${nonce}
        WHERE singleton AND contract >= ${relation(tx, "fitness_contract_floor")}() RETURNING contract`;
      if (!rows.length)
        throw new RaiseRefused("The database has no stored records contract.");
    },
    retry,
  );
}

/**
 * Whether a transaction holds the stored contract for update, as a raise
 * does until it commits: taking it to share fails at once.
 */
async function contractHeld(pool: Pool, retry: RaiseRetry = {}) {
  try {
    await pool.transaction(async (tx) => {
      await tx.unsafe(
        `SET LOCAL lock_timeout = '${Math.max(1, Math.floor(retry.lockTimeoutMs ?? 2000))}ms'`,
      );
      await tx`SELECT contract FROM ${relation(tx, "fitness_records_contract")} WHERE singleton FOR SHARE NOWAIT`;
    });
    return false;
  } catch (error) {
    if (lockBusy(error)) return true;
    throw error;
  }
}

/**
 * The guarded tables that lack the write guard: the table is missing, or
 * has no enabled `fitness_require_contract` trigger that runs Fitness's
 * guard function before every insert, update, delete and truncate.
 */
async function unguarded(sql: TransactionSql, schema: string) {
  // tgtype bits: BEFORE 2, INSERT 4, DELETE 8, UPDATE 16, TRUNCATE 32,
  // with ROW (1) unset for a statement trigger.
  const rows = await sql`
    SELECT g.name
    FROM unnest(${[...guardedTables]}::text[]) AS g(name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_trigger t ON t.tgrelid = c.oid
      JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE n.nspname = ${schema}
        AND c.relname = g.name
        AND c.relkind = 'r'
        AND t.tgname = 'fitness_require_contract'
        AND NOT t.tgisinternal
        AND t.tgenabled IN ('O', 'A')
        AND t.tgtype = 62
        AND p.proname = 'fitness_require_contract'
        AND pn.nspname = ${schema})
    ORDER BY g.name`;
  return rows.map((row) => String(row.name));
}

/**
 * Proves the write guard after the new contract is stored, inside the
 * raise transaction: with `declared` as the declared contract, a write
 * that changes no rows must fail with the guard's SQLSTATE on every
 * guarded table, and the placeholder under each name earlier code gave the
 * records, receipts and plan proposals for `target` must refuse a read.
 * Each attempt runs in a savepoint, so the declaration and anything the
 * attempt did roll back. Refuses when any of them gets through.
 */
async function proveGuard(
  sql: TransactionSql,
  declared: number,
  target: number,
) {
  const passed: string[] = [];
  for (const table of guardedTables) {
    const name = relationName(sql, table);
    for (const write of [
      `INSERT INTO ${name} SELECT * FROM ${name} WHERE false`,
      `UPDATE ${name} SET owner_id = owner_id WHERE false`,
      `DELETE FROM ${name} WHERE false`,
    ]) {
      const refused = await sql
        .savepoint(async (attempt) => {
          await attempt`SELECT set_config('fitness.contract', ${String(declared)}, true)`;
          await attempt.unsafe(write);
        })
        .then(
          () => false,
          (error: unknown) =>
            error !== null &&
            typeof error === "object" &&
            Reflect.get(error, "code") === contractGuardState,
        );
      if (!refused) passed.push(write.split(" ")[0] ?? write);
    }
    if (passed.length)
      throw new RaiseRefused(
        `With contract ${declared} declared, ${passed.join(", ")} on ${table} wasn't refused by the write guard. The stored contract is unchanged.`,
      );
  }
  for (const table of [
    "fitness_records",
    "fitness_operations",
    "fitness_plan_proposals",
  ]) {
    const placeholder = `${table}_c${target}`;
    const refused = await sql
      .savepoint((attempt) =>
        attempt.unsafe(
          `SELECT count(*) FROM ${relationName(sql, placeholder)}`,
        ),
      )
      .then(
        () => false,
        (error: unknown) =>
          error !== null &&
          typeof error === "object" &&
          Reflect.get(error, "code") === contractGuardState,
      );
    if (!refused)
      throw new RaiseRefused(
        `${placeholder} doesn't refuse reads, so earlier code could use it. The stored contract is unchanged.`,
      );
  }
}

/**
 * Stores `target` as the records contract unless the stored one is already
 * that or higher, in one transaction. It takes the lock on the stored
 * contract first, without waiting, and holds new loads and saves until it
 * commits. It refuses unless the write guard is installed and enabled on
 * every guarded table. It then locks those tables against writes, without
 * waiting, so a write from earlier code either finished before it or
 * starts after the commit and meets the guard. It stores the new contract
 * with the TestFlight build and the time, reserves the names earlier code
 * gave the tables for `target`, and proves the guard with the contract
 * before `target` declared. Every statement waits at most
 * `lockTimeoutMs` for a lock; while the stored contract or the tables stay
 * busy, the transaction rolls back and runs again after a growing pause,
 * up to `attempts` times. With every lock held, `beforeCommit` runs last,
 * with the contract read under the lock; when it throws, the transaction
 * rolls back, leaving the stored contract unchanged.
 */
export async function raiseStored(
  pool: Pool,
  target: number,
  testflightBuild: number | null,
  retry: RaiseRetry = {},
  beforeCommit: (stored: number, schema: string) => Promise<unknown> = () =>
    Promise.resolve(),
) {
  const schema = pool.schema;
  return withLockRetry(
    pool,
    async (tx) => {
      const [row] =
        // Without waiting: a load or save holding the stored contract
        // makes this attempt roll back and the next one try again.
        await tx`SELECT contract FROM ${relation(tx, "fitness_records_contract")} WHERE singleton AND contract >= ${relation(tx, "fitness_contract_floor")}() FOR UPDATE NOWAIT`;
      if (!row)
        throw new RaiseRefused("The database has no stored records contract.");
      const before = z
        .object({ contract: z.number().int().positive() })
        .parse(row).contract;
      if (before >= target) return { before, after: before };
      const missing = await unguarded(tx, schema);
      if (missing.length)
        throw new RaiseRefused(
          `The write guard isn't installed and enabled on ${missing.join(", ")}. Apply schema.sql with bun run db:migrate. The stored contract is unchanged.`,
        );
      await tx.unsafe(
        `LOCK TABLE ${guardedTables.map((table) => relationName(tx, table)).join(", ")} IN EXCLUSIVE MODE NOWAIT`,
      );
      await tx`
        UPDATE ${relation(tx, "fitness_records_contract")}
        SET contract=${target}, testflight_build=${testflightBuild}, raised_at=now()
        WHERE singleton AND contract < ${target}`;
      // The names earlier code gave the tables for this contract hold
      // placeholders that refuse every read and write.
      await tx.unsafe(
        `SELECT ${relationName(tx, "fitness_reserve_renamed")}($1)`,
        [target],
      );
      await tx.unsafe(
        `CREATE OR REPLACE FUNCTION ${relationName(tx, "fitness_contract_floor")}() RETURNS integer LANGUAGE sql IMMUTABLE RETURN ${z.number().int().positive().parse(target)}`,
      );
      await proveGuard(tx, target - 1, target);
      await beforeCommit(before, schema);
      return { before, after: target };
    },
    retry,
  );
}

/** The line every run ends with. */
export const nextSteps =
  "See apps/fitness/README.md, Raising the records contract, for what to do next.";

/** What a sample of production must show to count for this run. */
type Expected = {
  database?: string;
  schema?: string;
  nonce: string;
};
/** One sample of production: the facts it showed, and its range. */
type Observed = {
  ok: boolean;
  facts: string[];
  range?: ContractRange;
};

/**
 * One sample of production, which counts only when production reads the
 * database with this identity, in the schema this command is configured
 * for, and reports this run's check value. Its facts are the range it
 * reported, with the deployment that answered, then each check it failed.
 */
async function sampleFor(expected: Expected, get?: Fetch): Promise<Observed> {
  const sample = await sampleContract(production, get);
  if (!sample.ok) return { ok: false, facts: [sample.fact] };
  const { range } = sample;
  const facts = [
    `${production}/api/contract reports minimum ${range.minimum} and highest ${range.highest}${range.deployment ? ` from deployment ${range.deployment}` : ""}.`,
  ];
  if (range.database !== expected.database)
    facts.push("Production uses a different database.");
  else {
    if (range.schema === null)
      facts.push("Production didn't report which schema it reads.");
    else if (range.schema !== expected.schema)
      facts.push(
        "Production reads its records contract from another schema of that database.",
      );
    // A copy of the database, such as a branch of it, has its identity
    // but not the check value this run stored.
    if (range.nonce !== expected.nonce)
      facts.push(
        "Production didn't report this run's check value; another raise may have replaced it, or production runs older code.",
      );
  }
  return { ok: facts.length === 1, facts, range };
}

type Checks = {
  get?: Fetch;
  gh?: Gh;
  retry?: RaiseRetry;
  beforeCommit?: () => Promise<void>;
};

/**
 * The raise itself: checks production and TestFlight, then raises the
 * stored contract, saying each fact. Throws `RaiseRefused` when a check
 * refuses.
 */
async function raiseChecked(
  pool: Pool,
  target: number,
  testflightBuild: number,
  nonce: string,
  checks: Checks,
  say: (line: string) => void,
) {
  const stored = await storedContract(pool, checks.retry);
  say(`Fitness stores records contract ${stored.contract}.`);
  if (stored.contract >= target)
    return say("The stored contract is unchanged.");
  // Each contract is released and raised in turn.
  if (target !== stored.contract + 1) {
    say(
      `A raise moves one records contract at a time: Fitness stores ${stored.contract}, so the target is ${stored.contract + 1}.`,
    );
    return say("The stored contract is unchanged.");
  }
  // A sample counts when production reads this database, understands the
  // target and serves the contract stored before the raise.
  const sample = async (minimum: number, schema = stored.schema) => {
    const result = await sampleFor(
      { database: stored.database, schema, nonce },
      checks.get,
    );
    for (const fact of result.facts) say(fact);
    if (!result.ok || !result.range || result.range.highest < target)
      return false;
    if (result.range.minimum === minimum) return true;
    say(`Production's minimum isn't the stored records contract ${minimum}.`);
    return false;
  };
  if (!(await sample(stored.contract)))
    return say("The stored contract is unchanged.");
  const build = await checkTestFlight(target, testflightBuild, checks.gh);
  say(
    `TestFlight build ${testflightBuild} comes from ${build.sha} (${build.url}).`,
  );
  if (!(await sample(stored.contract)))
    return say("The stored contract is unchanged.");
  const raised = await raiseStored(
    pool,
    target,
    testflightBuild,
    checks.retry,
    async (locked, schema) => {
      if (!(await sample(locked, schema)))
        throw new RaiseRefused(
          "That sample was taken with the raise ready to commit. The stored contract is unchanged.",
        );
      await checks.beforeCommit?.();
    },
  );
  say(
    raised.after === raised.before
      ? `Fitness already stored records contract ${raised.before}. The stored contract is unchanged.`
      : `Raised the stored records contract from ${raised.before} to ${raised.after}.`,
  );
}

/**
 * Runs the raise, saying each fact it observes in order, then `nextSteps`.
 * After all database work it reads the stored contract, checks that no
 * other raise holds it, samples production and reads the stored contract
 * again. Returns the exit code: 0 only when both reads are the target, the
 * sample reads this database and reports the target as its minimum. Every
 * statement runs in a transaction pinned to Fitness's schema.
 */
export async function runRaise(
  pool: Pool,
  args: readonly string[],
  checks: Checks = {},
  say: (line: string) => void = console.log,
) {
  let code = 1;
  try {
    code = await raiseRun(pool, args, checks, say);
  } catch (error) {
    // Only the error's code: a message can carry the database's address
    // or credentials.
    say(`The raise stopped with an error${errorCode(error)}.`);
  }
  say(nextSteps);
  return code;
}

/** ` (CODE)` for an error with a short code, such as ECONNREFUSED or 28P01. */
function errorCode(error: unknown) {
  const code: unknown =
    error && typeof error === "object" ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)
    ? ` (${code})`
    : "";
}

async function raiseRun(
  pool: Pool,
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
  // Each run's own nonce, which every sample must report.
  const nonce = crypto.randomUUID();
  try {
    if (!(await canRaise(pool, checks.retry))) {
      say(
        "Use the database role that owns Fitness's records tables and contract objects, has their required grants, and can create objects in its schema. The stored contract is unchanged.",
      );
      return 1;
    }
    await storeNonce(pool, nonce, checks.retry);
    await raiseChecked(pool, target, testflightBuild, nonce, checks, say);
  } catch (error) {
    if (!(error instanceof RaiseRefused)) throw error;
    say(error.message);
  }
  // Every database step is done; these reads and this sample alone decide
  // the exit code.
  const read = async (fact: (contract: number) => string) => {
    try {
      const stored = await storedContract(pool, checks.retry);
      say(fact(stored.contract));
      return stored;
    } catch {
      say("The stored records contract couldn't be read.");
      return undefined;
    }
  };
  const before = await read((n) => `Fitness stores records contract ${n}.`);
  if (before && (await contractHeld(pool, checks.retry))) {
    say("Another raise holds the stored records contract.");
    return 1;
  }
  const last = await sampleFor(
    { database: before?.database, schema: before?.schema, nonce },
    checks.get,
  );
  for (const fact of last.facts) say(fact);
  const after = await read(
    (n) => `After that sample, Fitness stores records contract ${n}.`,
  );
  return before?.contract === target &&
    after?.contract === target &&
    after.database === before.database &&
    last.ok &&
    last.range?.minimum === target
    ? 0
    : 1;
}

/**
 * The command: opens the database inside its own error handling, so a
 * missing or malformed DATABASE_URL gets a fixed message that never shows
 * the URL or any part of it, then runs the raise in Fitness's schema
 * (FITNESS_DATABASE_SCHEMA, or public). Returns the exit code.
 */
export async function raiseCommand(
  args: readonly string[],
  say: (line: string) => void = console.log,
  open: () => Promise<Pool> = async () =>
    (await import("../src/server/db")).processPool(),
) {
  if (!process.env.DATABASE_URL) {
    say("DATABASE_URL isn't set.");
    say(nextSteps);
    return 1;
  }
  try {
    (await import("../src/server/db")).databaseSchema();
  } catch (error) {
    say(error instanceof Error ? error.message : String(error));
    say(nextSteps);
    return 1;
  }
  let pool: Pool;
  try {
    pool = await open();
  } catch {
    say("DATABASE_URL isn't a database URL this command can use.");
    say(nextSteps);
    return 1;
  }
  try {
    const sha = process.env.RELEASE_SHA;
    return await runRaise(
      pool,
      args,
      {
        beforeCommit: sha ? () => requireCurrentReleaseMain(sha) : undefined,
      },
      say,
    );
  } finally {
    await pool.end().catch(() => undefined);
  }
}

if (import.meta.main)
  process.exitCode = await raiseCommand(process.argv.slice(2));
