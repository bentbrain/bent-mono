import { expect, test } from "bun:test";
import {
  RaiseRefused,
  checkProduction,
  checkTestFlight,
  declaredContract,
  raiseArguments,
} from "../scripts/contract-raise";

test("a raise names its contract and the TestFlight build testers can install", () => {
  expect(raiseArguments(["5", "--testflight-build", "15"])).toEqual({
    target: 5,
    testflightBuild: 15,
  });
  expect(raiseArguments(["--testflight-build", "15", "5"])).toEqual({
    target: 5,
    testflightBuild: 15,
  });
  expect(() => raiseArguments(["5"])).toThrow("--testflight-build");
  expect(() => raiseArguments(["5", "--testflight-build"])).toThrow(
    "--testflight-build",
  );
  expect(() => raiseArguments(["5", "--testflight-build", "x"])).toThrow(
    RaiseRefused,
  );
  for (const args of [[], ["five"], ["1"], ["5", "6"], ["5.5"]])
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

test("production must serve a deployment that understands the contract", async () => {
  expect(
    await checkProduction(5, answer(200, { highest: 5, minimum: 4 })),
  ).toEqual({ highest: 5, minimum: 4 });
  await expect(
    checkProduction(5, answer(200, { highest: 4, minimum: 4 })),
  ).rejects.toThrow(
    "Production understands records contract 4. Release a website that understands 5 first.",
  );
  // Releases before the contract endpoint answer "not found".
  await expect(checkProduction(5, answer(404))).rejects.toThrow("answered 404");
  await expect(checkProduction(5, answer(307))).rejects.toThrow("redirected");
  await expect(
    checkProduction(5, answer(200, { highest: "5" })),
  ).rejects.toThrow("didn't report its records contract");
  await expect(
    checkProduction(5, () => Promise.reject(new TypeError("offline"))),
  ).rejects.toThrow("Couldn't reach");
});

test("the declared contract is read from the app contract source", () => {
  expect(declaredContract("/** x */\nexport const appContract = 5;\n")).toBe(5);
  expect(declaredContract("export const appContract = four;")).toBeUndefined();
});

const sha = (digit: string) => digit.repeat(40);
function github(
  runs: object[],
  contracts: Record<string, number>,
  compare: Record<string, string> = {},
) {
  const calls: string[] = [];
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
        `export const appContract = ${contracts[source[1]] ?? 4};\n`,
      );
    const compared = /compare\/([0-9a-f]{40})\.\.\.main$/.exec(path);
    if (compared?.[1])
      return Promise.resolve(
        JSON.stringify({ status: compare[compared[1]] ?? "ahead" }),
      );
    return Promise.reject(new Error(`Unexpected call ${path}`));
  };
  return { gh, calls };
}
const run = (head: string, changes: object = {}) => ({
  id: 1,
  head_sha: head,
  head_branch: "main",
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/bentbrain/bent-mono/actions/runs/${head.slice(0, 4)}`,
  ...changes,
});

test("TestFlight needs a successful iOS release of a main commit that declares the contract", async () => {
  const { gh, calls } = github([run(sha("b")), run(sha("a"))], {
    [sha("b")]: 5,
    [sha("a")]: 4,
  });
  expect(await checkTestFlight(5, gh)).toEqual({
    sha: sha("b"),
    url: "https://github.com/bentbrain/bent-mono/actions/runs/bbbb",
  });
  expect(calls[0]).toBe(
    "repos/bentbrain/bent-mono/actions/workflows/deploy-fitness-ios.yml/runs?branch=main&event=workflow_dispatch&status=success&per_page=100",
  );

  // Builds that declare an older contract don't count.
  await expect(
    checkTestFlight(5, github([run(sha("a"))], { [sha("a")]: 4 }).gh),
  ).rejects.toThrow(
    "GitHub has no successful Deploy Fitness iOS run of a main commit that declares records contract 5.",
  );
  // Neither do failed runs, runs from other branches, or commits not on main.
  for (const changes of [
    { conclusion: "failure" },
    { head_branch: "t3/fitness" },
    { event: "push" },
  ])
    await expect(
      checkTestFlight(
        5,
        github([run(sha("c"), changes)], { [sha("c")]: 5 }).gh,
      ),
    ).rejects.toThrow(RaiseRefused);
  await expect(
    checkTestFlight(
      5,
      github([run(sha("d"))], { [sha("d")]: 5 }, { [sha("d")]: "diverged" }).gh,
    ),
  ).rejects.toThrow(RaiseRefused);
  expect(
    (
      await checkTestFlight(
        5,
        github([run(sha("e"))], { [sha("e")]: 6 }, { [sha("e")]: "identical" })
          .gh,
      )
    ).sha,
  ).toBe(sha("e"));
});
