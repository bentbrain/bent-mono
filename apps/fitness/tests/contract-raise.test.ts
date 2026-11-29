import { expect, test } from "bun:test";
import {
  RaiseRefused,
  checkTestFlight,
  loggedBuild,
  raiseArguments,
} from "../scripts/contract-raise";
import { github, releaseLog, run, sha } from "./raise-fakes";

test("a raise names its contract and the TestFlight build testers can install, during a production freeze", () => {
  const parsed = { target: 5, testflightBuild: 15 };
  expect(
    raiseArguments(["5", "--testflight-build", "15", "--production-frozen"]),
  ).toEqual(parsed);
  expect(
    raiseArguments(["--production-frozen", "--testflight-build", "15", "5"]),
  ).toEqual(parsed);
  expect(() => raiseArguments(["5", "--testflight-build", "15"])).toThrow(
    "--production-frozen is missing.",
  );
  expect(() => raiseArguments(["5"])).toThrow("--testflight-build");
  expect(() => raiseArguments(["5", "--testflight-build"])).toThrow(
    "--testflight-build",
  );
  expect(() => raiseArguments(["5", "--testflight-build", "x"])).toThrow(
    "--testflight-build",
  );
  for (const args of [
    [],
    ["five"],
    ["1"],
    ["5", "6"],
    ["5.5"],
    ["5", "--vercel-config", "file"],
  ])
    expect(() => raiseArguments([...args, "--testflight-build", "15"])).toThrow(
      "Usage: bun run contract:raise",
    );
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
