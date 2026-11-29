/**
 * Raises the records contract Fitness stores and serves:
 *
 *   bun run contract:raise <contract> --testflight-build <number>
 *
 * Run it with the production DATABASE_URL. It never lowers the stored
 * contract. Before raising it, it checks that production
 * (https://fitness.bent.build) serves a deployment that understands the
 * contract, and that GitHub has a successful Deploy Fitness iOS run of a
 * main commit whose app declares it. `--testflight-build` names the
 * TestFlight build from that run, once you've confirmed testers can
 * install it.
 */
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

/** The contract to raise to and the TestFlight build, from the arguments. */
export function raiseArguments(args: readonly string[]) {
  const usage =
    "Usage: bun run contract:raise <contract> --testflight-build <number>";
  const rest = [...args];
  let testflightBuild: number | undefined;
  const flag = rest.indexOf("--testflight-build");
  if (flag !== -1) {
    testflightBuild = positive(rest[flag + 1]);
    rest.splice(flag, 2);
  }
  const [value, ...extra] = rest;
  const target = positive(value);
  if (!target || target < 2 || extra.length) throw new RaiseRefused(usage);
  if (!testflightBuild)
    throw new RaiseRefused(
      `Name the TestFlight build that declares contract ${target} with --testflight-build, once you've confirmed testers can install it.\n${usage}`,
    );
  return { target, testflightBuild };
}

const status = z.object({
  highest: z.number().int().positive(),
  minimum: z.number().int().positive(),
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
    throw new RaiseRefused(`${url} didn't report its records contract.`);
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

/**
 * The newest successful Deploy Fitness iOS run of a main commit whose app
 * declares `target` or newer. Refuses when there is none.
 */
export async function checkTestFlight(target: number, gh: Gh = githubApi) {
  const listed = runs.parse(
    JSON.parse(
      await gh(
        `repos/${repository}/actions/workflows/${workflow}/runs?branch=main&event=workflow_dispatch&status=success&per_page=100`,
      ),
    ),
  );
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
    return { sha: run.head_sha, url: run.html_url };
  }
  throw new RaiseRefused(
    `GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract ${target}. Release that build to TestFlight first.`,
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
 * that or higher. The update waits for loads and saves that read the
 * contract before it.
 */
export async function raiseStored(
  sql: Sql,
  target: number,
  testflightBuild: number,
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
    await tx`UPDATE fitness_records_contract SET contract=${target}, testflight_build=${testflightBuild}, raised_at=now() WHERE singleton AND contract < ${target}`;
    return { before, after: target };
  });
}

/** Checks production and TestFlight, then raises the stored contract. */
export async function raiseContract(
  sql: Sql,
  args: readonly string[],
  checks: { get?: Fetch; gh?: Gh } = {},
) {
  const { target, testflightBuild } = raiseArguments(args);
  const stored = await storedContract(sql);
  if (stored >= target)
    return `Fitness already stores records contract ${stored}. Nothing changed.`;
  const served = await checkProduction(target, checks.get);
  const build = await checkTestFlight(target, checks.gh);
  const raised = await raiseStored(sql, target, testflightBuild);
  if (raised.after === raised.before)
    return `Fitness already stores records contract ${raised.before}. Nothing changed.`;
  return [
    `Raised the records contract from ${raised.before} to ${raised.after}.`,
    `Production understands ${served.highest}. TestFlight build ${testflightBuild} comes from ${build.sha} (${build.url}).`,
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
