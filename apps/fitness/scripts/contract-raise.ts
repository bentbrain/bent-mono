/**
 * Raises the records contract Fitness stores and serves:
 *
 *   bun run contract:raise <contract> --testflight-build <number>
 *     --vercel-config <file> [--remove-older-deployments]
 *
 * Run it with the production DATABASE_URL, VERCEL_TOKEN set and `gh`
 * signed in. It never lowers the stored contract. Earlier deployments read
 * records without checking the stored contract, so before raising it, it
 * checks that:
 *
 * - production (https://fitness.bent.build) serves a deployment that
 *   understands the contract, and Vercel names that deployment as the
 *   project's production deployment;
 * - the project has no other ready production deployment, which could
 *   still serve the database through its own URL, a shared link, a bypass
 *   or a rollback. `--remove-older-deployments` deletes them first, after
 *   listing them;
 * - the project's DATABASE_URL for production isn't also given to preview
 *   or development deployments;
 * - GitHub has a successful Deploy Fitness iOS run of a main commit whose
 *   app declares the contract, and that run submitted `--testflight-build`.
 *
 * It then locks the stored contract, so loads and saves wait, checks
 * production and Vercel again and writes the new contract before
 * unlocking. `--vercel-config` is the protected release configuration the
 * Vercel release uses, with `teamId` and `projectId`. Confirm testers can
 * install the TestFlight build before running it.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod";
import type { Sql } from "postgres";

const production = "https://fitness.bent.build";
const repository = "bentbrain/bent-mono";
const workflow = "deploy-fitness-ios.yml";
const contractSource = "packages/fitness-contracts/src/app.ts";

/** A refusal with the reason to show. */
export class RaiseRefused extends Error {}

const positive = (value: string | undefined) => {
  const number = Number(value);
  return value && /^\d+$/.test(value) && Number.isSafeInteger(number)
    ? number
    : undefined;
};

const usage =
  "Usage: bun run contract:raise <contract> --testflight-build <number> --vercel-config <file> [--remove-older-deployments]";

/** The contract, the TestFlight build and the release configuration's path, from the arguments. */
export function raiseArguments(args: readonly string[]) {
  const rest = [...args];
  const option = (name: string) => {
    const at = rest.indexOf(name);
    if (at === -1) return undefined;
    const value = rest[at + 1];
    rest.splice(at, 2);
    return value ?? "";
  };
  const build = option("--testflight-build");
  const vercelConfig = option("--vercel-config");
  const removal = rest.indexOf("--remove-older-deployments");
  if (removal !== -1) rest.splice(removal, 1);
  const [value, ...extra] = rest;
  const target = positive(value);
  if (!target || target < 2 || extra.length) throw new RaiseRefused(usage);
  const testflightBuild = positive(build);
  if (!testflightBuild)
    throw new RaiseRefused(
      `Name the TestFlight build that declares contract ${target} with --testflight-build, once you've confirmed testers can install it.\n${usage}`,
    );
  if (!vercelConfig)
    throw new RaiseRefused(
      `Name the protected Vercel release configuration with --vercel-config.\n${usage}`,
    );
  return {
    target,
    testflightBuild,
    vercelConfig,
    removeOlderDeployments: removal !== -1,
  };
}

const status = z.object({
  highest: z.number().int().positive(),
  minimum: z.number().int().positive(),
  deployment: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
});
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Refuses unless production serves a deployment that understands `target`. */
export async function checkProduction(target: number, get: Fetch = fetch) {
  const url = `${production}/api/contract`;
  let response: Response;
  try {
    response = await get(url, {
      redirect: "manual",
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new RaiseRefused(`Couldn't reach ${url}. Try again shortly.`);
  }
  if (response.status !== 200)
    throw new RaiseRefused(
      response.status >= 300 && response.status < 400
        ? `${url} redirected. Check the production domain before raising the contract.`
        : `${url} answered ${response.status}. Release a website that reports its records contract first.`,
    );
  const parsed = status.safeParse(await response.json().catch(() => null));
  if (!parsed.success)
    throw new RaiseRefused(
      `${url} didn't report its records contract and deployment.`,
    );
  if (parsed.data.highest < target)
    throw new RaiseRefused(
      `Production understands records contract ${parsed.data.highest}. Release a website that understands ${target} first.`,
    );
  return parsed.data;
}

/** The `appContract` a copy of packages/fitness-contracts/src/app.ts declares. */
export function declaredContract(source: string) {
  const match = /^export const appContract = (\d+);$/m.exec(source);
  return match ? Number(match[1]) : undefined;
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
export async function storedContract(sql: Sql) {
  const [row] =
    await sql`SELECT contract FROM fitness_records_contract WHERE singleton`;
  if (!row)
    throw new RaiseRefused(
      "The database has no stored records contract. Apply schema.sql with bun run db:migrate first.",
    );
  return storedRow.parse(row).contract;
}

/**
 * Stores `target` as the records contract unless the stored one is already
 * that or higher. The lock waits for loads and saves that read the
 * contract before it, and holds new ones while `whileLocked` runs and the
 * new contract is written.
 */
export async function raiseStored(
  sql: Sql,
  target: number,
  testflightBuild: number,
  whileLocked: () => Promise<void> = async () => undefined,
) {
  return sql.begin(async (tx) => {
    const [row] =
      await tx`SELECT contract FROM fitness_records_contract WHERE singleton FOR UPDATE`;
    if (!row)
      throw new RaiseRefused(
        "The database has no stored records contract. Apply schema.sql with bun run db:migrate first.",
      );
    const before = storedRow.parse(row).contract;
    if (before >= target) return { before, after: before };
    // Loads and saves wait while the last checks run.
    await whileLocked();
    await tx`UPDATE fitness_records_contract SET contract=${target}, testflight_build=${testflightBuild}, raised_at=now() WHERE singleton AND contract < ${target}`;
    return { before, after: target };
  });
}

const releaseConfig = z.object({
  teamId: z.string().regex(/^team_[A-Za-z0-9-]+$/),
  projectId: z.string().regex(/^prj_[A-Za-z0-9-]+$/),
});
type ReleaseConfig = z.infer<typeof releaseConfig>;

/**
 * The protected Vercel release configuration: a private file the operator
 * owns, not a link.
 */
export async function readReleaseConfig(path: string): Promise<ReleaseConfig> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new RaiseRefused(
      `Couldn't open the release configuration at ${path}.`,
    );
  }
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0
    )
      throw new RaiseRefused(
        "The release configuration must be a private file you own.",
      );
    const parsed = releaseConfig.safeParse(
      JSON.parse(await handle.readFile("utf8")),
    );
    if (!parsed.success)
      throw new RaiseRefused(
        "The release configuration needs teamId and projectId.",
      );
    return parsed.data;
  } finally {
    await handle.close();
  }
}

type Vercel = (path: string, method?: "GET" | "DELETE") => Promise<unknown>;

/**
 * Calls the Vercel API with VERCEL_TOKEN, which it never shows. Replies
 * are read only for the fields the checks need.
 */
function vercelApi(config: ReleaseConfig): Vercel {
  return async (path, method = "GET") => {
    const token = process.env.VERCEL_TOKEN;
    if (!token)
      throw new RaiseRefused("Set VERCEL_TOKEN to read the Vercel project.");
    let response: Response;
    try {
      response = await fetch(
        `https://api.vercel.com${path}${path.includes("?") ? "&" : "?"}teamId=${config.teamId}`,
        {
          method,
          headers: { Authorization: `Bearer ${token}` },
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        },
      );
    } catch {
      throw new RaiseRefused(
        "Couldn't reach the Vercel API. Try again shortly.",
      );
    }
    if (!response.ok)
      throw new RaiseRefused(
        `The Vercel API answered ${response.status} for ${method} ${path.split("?")[0]}.`,
      );
    return response.json();
  };
}

const project = z.object({
  id: z.string(),
  accountId: z.string(),
  name: z.string(),
  targets: z.object({ production: z.object({ id: z.string() }) }),
});
const deployment = z.object({
  id: z.string(),
  readyState: z.string(),
  target: z.string().nullable(),
  projectId: z.string(),
});
const deploymentList = z.object({
  deployments: z.array(
    z.object({
      uid: z.string(),
      created: z.number(),
      state: z.string().optional(),
      readyState: z.string().optional(),
    }),
  ),
  pagination: z
    .object({ next: z.number().nullable().optional() })
    .nullable()
    .optional(),
});
const environment = z.object({
  envs: z.array(z.object({ key: z.string(), target: z.unknown() })),
});
/** States in which a deployment may still serve requests. */
const unfinished = new Set(["INITIALIZING", "QUEUED", "BUILDING"]);
const gone = new Set(["CANCELED", "ERROR", "DELETED"]);
type Listed = { id: string; created: number; state: string };

/** The project's production-target deployments, every page of them. */
async function productionDeployments(config: ReleaseConfig, vercel: Vercel) {
  const found: Listed[] = [];
  let until: number | undefined;
  for (let page = 0; page < 100; page++) {
    const listed = deploymentList.safeParse(
      await vercel(
        `/v6/deployments?projectId=${config.projectId}&target=production&limit=100${until ? `&until=${until}` : ""}`,
      ),
    );
    if (!listed.success)
      throw new RaiseRefused("Vercel didn't list the production deployments.");
    for (const item of listed.data.deployments)
      found.push({
        id: item.uid,
        created: item.created,
        state: item.readyState ?? item.state ?? "UNKNOWN",
      });
    const next = listed.data.pagination?.next;
    if (!next) return found;
    if (until !== undefined && next >= until)
      throw new RaiseRefused("Vercel's deployment list didn't move on.");
    until = next;
  }
  throw new RaiseRefused("The project has too many deployments to check.");
}

/**
 * Refuses unless Vercel names the deployment that answered production as
 * the project's ready production deployment, no other production
 * deployment is ready or building, and the production DATABASE_URL goes
 * to production deployments only. With `remove`, it first deletes the
 * other ready production deployments, after listing them with `log`.
 */
export async function checkVercel(
  config: ReleaseConfig,
  answered: string,
  vercel: Vercel,
  {
    remove = false,
    log = console.log,
  }: { remove?: boolean; log?: (line: string) => void } = {},
) {
  const found = project.safeParse(
    await vercel(`/v9/projects/${config.projectId}`),
  );
  if (!found.success)
    throw new RaiseRefused("The Vercel project has no production deployment.");
  const p = found.data;
  if (
    p.id !== config.projectId ||
    p.accountId !== config.teamId ||
    p.name !== "fitness"
  )
    throw new RaiseRefused(
      "The release configuration doesn't name the Fitness project.",
    );
  const current = p.targets.production.id;
  if (current !== answered)
    throw new RaiseRefused(
      `https://fitness.bent.build answered from ${answered}, but Vercel's production deployment is ${current}. Wait for the release to settle, then run it again.`,
    );
  const ready = deployment.safeParse(
    await vercel(`/v13/deployments/${current}`),
  );
  if (
    !ready.success ||
    ready.data.id !== current ||
    ready.data.readyState !== "READY" ||
    ready.data.target !== "production" ||
    ready.data.projectId !== config.projectId
  )
    throw new RaiseRefused(
      `Vercel's production deployment ${current} isn't ready.`,
    );
  const envs = environment.safeParse(
    await vercel(`/v10/projects/${config.projectId}/env`),
  );
  if (!envs.success)
    throw new RaiseRefused("Vercel didn't list the project's variables.");
  const targets = envs.data.envs
    .filter((item) => item.key === "DATABASE_URL")
    .map((item) =>
      Array.isArray(item.target)
        ? item.target.filter((t): t is string => typeof t === "string")
        : typeof item.target === "string"
          ? [item.target]
          : [],
    );
  if (!targets.some((target) => target.includes("production")))
    throw new RaiseRefused("The project has no production DATABASE_URL.");
  if (
    targets.some(
      (target) =>
        target.includes("production") &&
        (target.includes("preview") || target.includes("development")),
    )
  )
    throw new RaiseRefused(
      "The production DATABASE_URL also goes to preview or development deployments, which may run earlier code. Give it to production only first.",
    );
  const others = (await productionDeployments(config, vercel)).filter(
    (item) => item.id !== current && !gone.has(item.state),
  );
  const building = others.filter((item) => unfinished.has(item.state));
  if (building.length)
    throw new RaiseRefused(
      `Production deployments ${building.map((item) => item.id).join(", ")} are still building. Wait for them to finish, then run it again.`,
    );
  if (!others.length) return { production: current };
  const listing = others.map(
    (item) => `${item.id} (created ${new Date(item.created).toISOString()})`,
  );
  if (!remove)
    throw new RaiseRefused(
      [
        `The project has ${others.length} other ready production deployments, which read records without checking the stored contract:`,
        ...listing,
        "Run it again with --remove-older-deployments to delete them.",
      ].join("\n"),
    );
  log(`Deleting ${others.length} earlier production deployments:`);
  for (const line of listing) log(line);
  for (const item of others) {
    if (item.id === current) continue;
    await vercel(`/v13/deployments/${item.id}`, "DELETE");
  }
  return checkVercel(config, answered, vercel, { remove: false, log });
}

/** Checks production, TestFlight and Vercel, then raises the stored contract. */
export async function raiseContract(
  sql: Sql,
  args: readonly string[],
  checks: {
    get?: Fetch;
    gh?: Gh;
    vercel?: Vercel;
    readConfig?: (path: string) => Promise<ReleaseConfig>;
    log?: (line: string) => void;
  } = {},
) {
  const { target, testflightBuild, vercelConfig, removeOlderDeployments } =
    raiseArguments(args);
  const stored = await storedContract(sql);
  if (stored >= target)
    return `Fitness already stores records contract ${stored}. Nothing changed.`;
  const config = await (checks.readConfig ?? readReleaseConfig)(vercelConfig);
  const vercel = checks.vercel ?? vercelApi(config);
  const log = checks.log ?? console.log;
  const served = await checkProduction(target, checks.get);
  const build = await checkTestFlight(target, testflightBuild, checks.gh);
  await checkVercel(config, served.deployment, vercel, {
    remove: removeOlderDeployments,
    log,
  });
  const raised = await raiseStored(sql, target, testflightBuild, async () => {
    // Production may have changed since; loads and saves wait meanwhile.
    const latest = await checkProduction(target, checks.get);
    if (latest.deployment !== served.deployment)
      throw new RaiseRefused(
        "Production changed while the checks ran. Run it again once it settles.",
      );
    await checkVercel(config, latest.deployment, vercel, { log });
  });
  if (raised.after === raised.before)
    return `Fitness already stores records contract ${raised.before}. Nothing changed.`;
  return [
    `Raised the records contract from ${raised.before} to ${raised.after}.`,
    `Production ${served.deployment} understands ${served.highest}. TestFlight build ${testflightBuild} comes from ${build.sha} (${build.url}).`,
    "Don't roll production back to an earlier deployment now. Release forward instead.",
  ].join("\n");
}

if (import.meta.main) {
  if (!process.env.DATABASE_URL)
    throw new Error("Set the production DATABASE_URL.");
  const { database } = await import("../src/server/db");
  const sql = database();
  try {
    console.log(await raiseContract(sql, process.argv.slice(2)));
  } catch (error) {
    if (!(error instanceof RaiseRefused)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
