import { expect, test } from "bun:test";
import {
  RaiseRefused,
  checkProduction,
  checkTestFlight,
  freezeAdvice,
  loggedBuild,
  raiseArguments,
  readProduction,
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
    "Hold every production promotion, rollback and alias change for the Fitness project on Vercel until this command exits, then run it again with --production-frozen.",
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
  // Outside Vercel the endpoint names no deployment.
  expect(
    await checkProduction(
      5,
      answer(200, { highest: 5, minimum: 4, deployment: null }),
    ),
  ).toEqual({ highest: 5, minimum: 4, deployment: null });
  await expect(
    checkProduction(5, answer(200, { highest: "5", minimum: 4 })),
  ).rejects.toThrow("didn't report its records contract");
  await expect(
    checkProduction(5, () => Promise.reject(new TypeError("offline"))),
  ).rejects.toThrow("Couldn't reach");
  // A production that doesn't answer in time is refused too.
  const silent = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) =>
      init.signal?.addEventListener("abort", () =>
        reject(new Error("timed out")),
      ),
    );
  await expect(checkProduction(5, silent, 20)).rejects.toThrow(
    "Couldn't reach",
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

test("the freeze ends only when production serves the stored contract, and is released forward only when production's code doesn't", async () => {
  const sample = (status: number, body: unknown = {}) =>
    readProduction(() => Promise.resolve(Response.json(body, { status })));
  const advice = async (
    stored: number | undefined,
    reading: ReturnType<typeof sample>,
  ) => freezeAdvice(stored, await reading);
  // Served: the freeze can end.
  expect(
    await advice(5, sample(200, { highest: 5, minimum: 5, deployment })),
  ).toEqual({
    ends: true,
    text: "https://fitness.bent.build serves records contract 5, the one Fitness stores, so the production freeze can end now.",
  });
  // Production answers with code that doesn't serve it: release forward.
  for (const body of [
    { highest: 4, minimum: 4 },
    { highest: 5, minimum: 4 },
  ]) {
    const result = await advice(5, sample(200, body));
    expect(result.ends).toBe(false);
    expect(result.text).toContain(
      `runs code that doesn't serve it: it reports minimum ${body.minimum} and highest ${body.highest}. Keep the production freeze. Promote a deployment built from current main through the guarded release route`,
    );
  }
  // Anything else leaves the contract unknown: check, don't promote.
  const silent = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) =>
      init.signal?.addEventListener("abort", () =>
        reject(new Error("timed out")),
      ),
    );
  for (const [reading, problem] of [
    [sample(404), "answered 404."],
    [sample(503, { error: "unavailable" }), "answered 503."],
    [sample(307), "redirected."],
    [sample(200, { highest: "5" }), "didn't report its records contract."],
    [readProduction(silent, 20), "Couldn't reach"],
    [
      readProduction(() => Promise.reject(new TypeError("offline"))),
      "Couldn't reach",
    ],
  ] as const) {
    const result = await advice(5, reading);
    expect(result.ends).toBe(false);
    expect(result.text).toContain(problem);
    expect(result.text).toContain(
      "Keep the production freeze, and check fitness_records_contract in the production database, https://fitness.bent.build/api/contract and production's database access before promoting anything.",
    );
    expect(result.text).not.toContain("Promote a deployment");
  }
  // A minimum above the stored contract, or an unreadable stored contract,
  // is unknown too.
  for (const result of [
    await advice(5, sample(200, { highest: 6, minimum: 6 })),
    await advice(undefined, sample(200, { highest: 5, minimum: 5 })),
  ]) {
    expect(result.ends).toBe(false);
    expect(result.text).toContain("before promoting anything.");
    expect(result.text).not.toContain("Promote a deployment");
  }
});
