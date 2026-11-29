import { afterEach, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RaiseRefused,
  checkProduction,
  checkTestFlight,
  checkVercel,
  declaredContract,
  loggedBuild,
  raiseArguments,
  readReleaseConfig,
} from "../scripts/contract-raise";
import { github, releaseLog, run, sha, vercelProject } from "./raise-fakes";

const config = "/private/release-config.json";
test("a raise names its contract, the TestFlight build and the release configuration", () => {
  const parsed = {
    target: 5,
    testflightBuild: 15,
    vercelConfig: config,
    removeOlderDeployments: false,
  };
  expect(
    raiseArguments([
      "5",
      "--testflight-build",
      "15",
      "--vercel-config",
      config,
    ]),
  ).toEqual(parsed);
  expect(
    raiseArguments([
      "--vercel-config",
      config,
      "--testflight-build",
      "15",
      "5",
    ]),
  ).toEqual(parsed);
  expect(
    raiseArguments([
      "5",
      "--remove-older-deployments",
      "--testflight-build",
      "15",
      "--vercel-config",
      config,
    ]),
  ).toEqual({ ...parsed, removeOlderDeployments: true });
  expect(() => raiseArguments(["5", "--vercel-config", config])).toThrow(
    "--testflight-build",
  );
  expect(() =>
    raiseArguments(["5", "--testflight-build", "--vercel-config", config]),
  ).toThrow(RaiseRefused);
  expect(() =>
    raiseArguments(["5", "--testflight-build", "x", "--vercel-config", config]),
  ).toThrow("--testflight-build");
  expect(() => raiseArguments(["5", "--testflight-build", "15"])).toThrow(
    "--vercel-config",
  );
  for (const args of [[], ["five"], ["1"], ["5", "6"], ["5.5"]])
    expect(() =>
      raiseArguments([
        ...args,
        "--testflight-build",
        "15",
        "--vercel-config",
        config,
      ]),
    ).toThrow("Usage: bun run contract:raise");
});

const answer =
  (status: number, body: unknown = {}) =>
  (url: string, init: RequestInit) => {
    expect(url).toBe("https://fitness.bent.build/api/contract");
    // A redirect is refused, never followed.
    expect(init.redirect).toBe("manual");
    return Promise.resolve(Response.json(body, { status }));
  };
const deployment = "dpl_production";

test("production must serve a deployment that understands the contract", async () => {
  expect(
    await checkProduction(
      5,
      answer(200, { highest: 5, minimum: 4, deployment }),
    ),
  ).toEqual({ highest: 5, minimum: 4, deployment });
  await expect(
    checkProduction(5, answer(200, { highest: 4, minimum: 4, deployment })),
  ).rejects.toThrow(
    "Production understands records contract 4. Release a website that understands 5 first.",
  );
  // Releases before the contract endpoint answer "not found".
  await expect(checkProduction(5, answer(404))).rejects.toThrow("answered 404");
  await expect(checkProduction(5, answer(307))).rejects.toThrow("redirected");
  for (const body of [
    { highest: "5", minimum: 4, deployment },
    // Outside Vercel the endpoint names no deployment.
    { highest: 5, minimum: 4, deployment: null },
  ])
    await expect(checkProduction(5, answer(200, body))).rejects.toThrow(
      "didn't report its records contract and deployment",
    );
  await expect(
    checkProduction(5, () => Promise.reject(new TypeError("offline"))),
  ).rejects.toThrow("Couldn't reach");
});

const team = { teamId: "team_fixture", projectId: "prj_fixture" };
const earlier = [
  {
    uid: "dpl_earlier",
    created: Date.parse("2026-11-28T00:00:00.000Z"),
    state: "READY",
  },
  {
    uid: "dpl_staged",
    created: Date.parse("2026-11-30T00:00:00.000Z"),
    state: "READY",
  },
  { uid: "dpl_canceled", created: 1500, state: "CANCELED" },
];

test("Vercel must name the deployment that answered and have no other ready production deployment", async () => {
  const quiet = () => undefined;
  expect(
    await checkVercel(team, deployment, vercelProject().api, { log: quiet }),
  ).toEqual({ production: deployment });
  // Production answered from a deployment Vercel doesn't name.
  await expect(
    checkVercel(team, "dpl_earlier", vercelProject().api),
  ).rejects.toThrow("answered from dpl_earlier");
  await expect(
    checkVercel(team, deployment, vercelProject({ readyState: "ERROR" }).api),
  ).rejects.toThrow("isn't ready");
  await expect(
    checkVercel(
      { ...team, teamId: "team_other" },
      deployment,
      vercelProject().api,
    ),
  ).rejects.toThrow("doesn't name the Fitness project");

  // Earlier ready deployments could still serve records; canceled ones can't.
  const listed = vercelProject({ others: earlier });
  const refusal = checkVercel(team, deployment, listed.api);
  await expect(refusal).rejects.toThrow(
    "The project has 2 other ready production deployments",
  );
  await expect(refusal).rejects.toThrow(
    "dpl_earlier (created 2026-11-28T00:00:00.000Z)",
  );
  await expect(refusal).rejects.toThrow("--remove-older-deployments");
  expect(listed.calls.filter((call) => call.startsWith("DELETE"))).toEqual([]);

  // A deployment still building could become ready.
  await expect(
    checkVercel(
      team,
      deployment,
      vercelProject({
        others: [{ uid: "dpl_building", created: 2100, state: "BUILDING" }],
      }).api,
      { remove: true },
    ),
  ).rejects.toThrow("dpl_building are still building");

  // The production DATABASE_URL goes to production deployments only.
  for (const databaseTargets of [
    [["production", "preview"]],
    [["development", "production"]],
    [["development"]],
  ])
    await expect(
      checkVercel(team, deployment, vercelProject({ databaseTargets }).api),
    ).rejects.toThrow(/DATABASE_URL/);
  expect(
    await checkVercel(
      team,
      deployment,
      vercelProject({ databaseTargets: [["production"], ["preview"]] }).api,
    ),
  ).toEqual({ production: deployment });
});

test("removal lists the earlier production deployments, deletes them and never touches production", async () => {
  const lines: string[] = [];
  const listed = vercelProject({ others: earlier });
  expect(
    await checkVercel(team, deployment, listed.api, {
      remove: true,
      log: (line) => lines.push(line),
    }),
  ).toEqual({ production: deployment });
  expect(lines).toEqual([
    "Deleting 2 earlier production deployments:",
    "dpl_earlier (created 2026-11-28T00:00:00.000Z)",
    "dpl_staged (created 2026-11-30T00:00:00.000Z)",
  ]);
  const deletes = listed.calls.filter((call) => call.startsWith("DELETE"));
  expect(deletes).toEqual([
    "DELETE /v13/deployments/dpl_earlier",
    "DELETE /v13/deployments/dpl_staged",
  ]);
  // Listed before anything was deleted.
  expect(
    listed.calls.findIndex((call) => call.startsWith("GET /v6/")),
  ).toBeLessThan(listed.calls.indexOf(deletes[0] ?? ""));
  expect(listed.listed().map((item) => item.uid)).toEqual([
    deployment,
    "dpl_canceled",
  ]);
  // Nothing read from a reply is shown, secrets included.
  expect(lines.join("\n")).not.toContain("synthetic-secret");
});

let directory: string | undefined;
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

test("the release configuration is a private file the operator owns", async () => {
  directory = await mkdtemp(join(tmpdir(), "fitness-raise-"));
  const path = join(directory, "release-config.json");
  await writeFile(path, JSON.stringify({ ...team, requiredCheckId: "chk_x" }), {
    mode: 0o600,
  });
  expect(await readReleaseConfig(path)).toEqual(team);
  await chmod(path, 0o644);
  await expect(readReleaseConfig(path)).rejects.toThrow("private file");
  await chmod(path, 0o600);
  const link = join(directory, "link.json");
  await symlink(path, link);
  await expect(readReleaseConfig(link)).rejects.toThrow("Couldn't open");
  await writeFile(path, JSON.stringify({ teamId: "x" }), { mode: 0o600 });
  await expect(readReleaseConfig(path)).rejects.toThrow("teamId and projectId");
});

test("the declared contract is read from the app contract source", () => {
  expect(declaredContract("/** x */\nexport const appContract = 5;\n")).toBe(5);
  expect(declaredContract("export const appContract = four;")).toBeUndefined();
});

test("the build number is the one the archive check logged", () => {
  expect(loggedBuild(releaseLog("15"))).toBe("15");
  // Earlier releases built on EAS and logged the build's ID too.
  expect(
    loggedBuild(
      '2026-11-29T06:31:04.3525900Z {"status":"built","buildId":"84e456e8","version":"1.0.0","buildNumber":"14"}',
    ),
  ).toBe("14");
  // Two different build numbers in one log read as none.
  expect(
    loggedBuild(
      releaseLog("15") +
        '\n2026-11-29T08:48:34.6Z {"status":"built","version":"1.0.0","buildNumber":"16"}',
    ),
  ).toBeUndefined();
  expect(loggedBuild(releaseLog("15").replace('"built"', '"failed"'))).toBe(
    undefined,
  );
  expect(loggedBuild("")).toBeUndefined();
});

test("TestFlight needs the build a successful iOS release of a main commit that declares the contract submitted", async () => {
  const { gh, calls } = github([run(sha("b"), 2), run(sha("a"), 1)], {
    [sha("b")]: { contract: 5, build: "15" },
    [sha("a")]: { contract: 4, build: "14" },
  });
  expect(await checkTestFlight(5, 15, gh)).toEqual({
    sha: sha("b"),
    url: "https://github.com/bentbrain/bent-mono/actions/runs/2",
  });
  expect(calls[0]).toBe(
    "repos/bentbrain/bent-mono/actions/workflows/deploy-fitness-ios.yml/runs?branch=main&event=workflow_dispatch&status=success&per_page=100",
  );
  expect(calls).toContain("repos/bentbrain/bent-mono/actions/runs/2/jobs");
  expect(calls).toContain("repos/bentbrain/bent-mono/actions/jobs/20/logs");

  // A build number that run didn't submit is refused, with the ones it did.
  await expect(checkTestFlight(5, 14, gh)).rejects.toThrow(
    "TestFlight build 14 isn't one a successful Deploy Fitness iOS run submitted for records contract 5. Those runs submitted 15.",
  );
  // Builds that declare an older contract don't count.
  await expect(
    checkTestFlight(
      5,
      14,
      github([run(sha("a"), 1)], { [sha("a")]: { contract: 4, build: "14" } })
        .gh,
    ),
  ).rejects.toThrow(
    "GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract 5.",
  );
  // Neither do failed runs, runs from other branches, commits not on main,
  // or runs whose submission didn't succeed.
  for (const [changes, options] of [
    [{ conclusion: "failure" }, {}],
    [{ head_branch: "t3/fitness" }, {}],
    [{ event: "push" }, {}],
    [{}, { compare: "diverged" }],
    [{}, { submitted: false }],
  ] as const)
    await expect(
      checkTestFlight(
        5,
        15,
        github([{ ...run(sha("c"), 3), ...changes }], {
          [sha("c")]: { contract: 5, build: "15", ...options },
        }).gh,
      ),
    ).rejects.toThrow(RaiseRefused);
  expect(
    (
      await checkTestFlight(
        5,
        16,
        github([run(sha("e"), 4)], {
          [sha("e")]: { contract: 6, build: "16", compare: "identical" },
        }).gh,
      )
    ).sha,
  ).toBe(sha("e"));
});
