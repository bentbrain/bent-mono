/** Synthetic GitHub and Vercel replies for the contract raise's checks. */

export const sha = (digit: string) => digit.repeat(40);

/** A Deploy Fitness iOS job log, in GitHub's format, that built `build`. */
export function releaseLog(build: string) {
  return [
    "2026-11-29T08:48:33.5085710Z ##[group]Run node apps/fitness-ios/scripts/release-ios.mjs verify-archive --archive app.ipa",
    "2026-11-29T08:48:33.5086000Z ##[endgroup]",
    `2026-11-29T08:48:34.5038660Z {"status":"built","version":"1.0.0","buildNumber":"${build}"}`,
    "2026-11-29T08:49:02.1798250Z ##[group]Run node apps/fitness-ios/scripts/release-ios.mjs summary --status submitted",
  ].join("\n");
}

/** A Deploy Fitness iOS workflow run of `head`. */
export const run = (head: string, id: number) => ({
  id,
  head_sha: head,
  head_branch: "main",
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/bentbrain/bent-mono/actions/runs/${id}`,
});

type Commit = {
  contract: number;
  build: string;
  compare?: string;
  submitted?: boolean;
};

/** `gh api` over the listed runs, by the commit each built. */
export function github(
  runs: ReturnType<typeof run>[],
  commits: Record<string, Commit>,
) {
  const calls: string[] = [];
  const byId = new Map(runs.map((item) => [item.id, item]));
  const commitOf = (id: number) => commits[byId.get(id)?.head_sha ?? ""];
  const gh = (path: string, raw = false) => {
    calls.push(path);
    if (path.includes("/actions/workflows/deploy-fitness-ios.yml/runs?"))
      return Promise.resolve(JSON.stringify({ workflow_runs: runs }));
    const source =
      /contents\/packages\/fitness-contracts\/src\/app\.ts\?ref=([0-9a-f]{40})$/.exec(
        path,
      );
    if (source?.[1] && raw)
      return Promise.resolve(
        `export const appContract = ${commits[source[1]]?.contract ?? 4};\n`,
      );
    const compared = /compare\/([0-9a-f]{40})\.\.\.main$/.exec(path);
    if (compared?.[1])
      return Promise.resolve(
        JSON.stringify({ status: commits[compared[1]]?.compare ?? "ahead" }),
      );
    const jobs = /actions\/runs\/(\d+)\/jobs$/.exec(path);
    if (jobs?.[1]) {
      const id = Number(jobs[1]);
      const submitted = commitOf(id)?.submitted !== false;
      return Promise.resolve(
        JSON.stringify({
          jobs: [
            {
              id: id * 10,
              name: "release",
              conclusion: "success",
              steps: [
                {
                  name: "Submit the build to TestFlight",
                  conclusion: submitted ? "success" : "skipped",
                },
              ],
            },
          ],
        }),
      );
    }
    const logs = /actions\/jobs\/(\d+)\/logs$/.exec(path);
    if (logs?.[1] && raw)
      return Promise.resolve(
        releaseLog(commitOf(Number(logs[1]) / 10)?.build ?? ""),
      );
    return Promise.reject(new Error(`Unexpected call ${path}`));
  };
  return { gh, calls };
}

type Deployment = { uid: string; created: number; state: string };

/**
 * The Vercel API for a Fitness project whose production is
 * `dpl_production`, with `others` among its production deployments and
 * DATABASE_URL entries for `databaseTargets`. Deletions remove a
 * deployment from the list; `calls` records each request.
 */
export function vercelProject({
  others = [],
  databaseTargets = [["production"], ["development"]],
  readyState = "READY",
  production = "dpl_production",
  onCall,
}: {
  others?: Deployment[];
  databaseTargets?: string[][];
  readyState?: string;
  production?: string;
  onCall?: (path: string, method: string) => Promise<void> | void;
} = {}) {
  const calls: string[] = [];
  let listed: Deployment[] = [
    { uid: production, created: 2000, state: "READY" },
    ...others,
  ];
  const api = async (path: string, method = "GET") => {
    calls.push(`${method} ${path}`);
    await onCall?.(path, method);
    if (method === "DELETE") {
      const id = /^\/v13\/deployments\/(dpl_\w+)$/.exec(path)?.[1];
      if (!id) throw new Error(`Unexpected Vercel call ${method} ${path}`);
      listed = listed.filter((item) => item.uid !== id);
      return { uid: id, state: "DELETED" };
    }
    if (path === "/v9/projects/prj_fixture")
      return {
        id: "prj_fixture",
        accountId: "team_fixture",
        name: "fitness",
        // Fields the checks never read stay unread.
        protectionBypass: {
          "synthetic-secret": { scope: "automation-bypass" },
        },
        targets: { production: { id: production } },
      };
    if (path === `/v13/deployments/${production}`)
      return {
        id: production,
        readyState,
        target: "production",
        projectId: "prj_fixture",
      };
    if (path === "/v10/projects/prj_fixture/env")
      return {
        envs: databaseTargets.map((target) => ({
          key: "DATABASE_URL",
          target,
          value: "synthetic-encrypted",
        })),
      };
    if (
      path.startsWith("/v6/deployments?projectId=prj_fixture&target=production")
    )
      return { deployments: listed, pagination: { next: null } };
    throw new Error(`Unexpected Vercel call ${method} ${path}`);
  };
  return { api, calls, listed: () => listed };
}
