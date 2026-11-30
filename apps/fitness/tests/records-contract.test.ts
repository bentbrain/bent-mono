import { expect, test } from "bun:test";
import { appContract } from "@bent/fitness-contracts";
import {
  contractRange,
  declaredContract,
  recordsContractProblem,
  sampleContract,
} from "../scripts/records-contract";

const origin = "https://fitness.bent.build";
const database = "0b6d2c8e-5f1a-4c3b-9d7e-2a1f0e9c8b7a";
const answer =
  (status: number, body: unknown = {}) =>
  (url: string, init: RequestInit) => {
    expect(url).toBe(`${origin}/api/contract`);
    // A redirect is refused, never followed.
    expect(init.redirect).toBe("manual");
    return Promise.resolve(Response.json(body, { status }));
  };

test("the build's records contract is read from the checkout", async () => {
  const source = await Bun.file(
    new URL("../../../packages/fitness-contracts/src/app.ts", import.meta.url),
  ).text();
  expect(declaredContract(source)).toBe(appContract);
  expect(declaredContract("export const appContract = five;")).toBeUndefined();
});

test("production must serve the records contract the build declares", async () => {
  const check = (
    fetcher: Parameters<typeof recordsContractProblem>[0]["fetcher"],
  ) => recordsContractProblem({ origin, declared: 5, fetcher });
  expect(
    await check(
      answer(200, { highest: 5, minimum: 4, deployment: null, database }),
    ),
  ).toBeNull();
  expect(
    await check(
      answer(200, { highest: 6, minimum: 5, deployment: null, database }),
    ),
  ).toBeNull();
  expect(
    await check(
      answer(200, { highest: 5, minimum: 5, deployment: null, database }),
    ),
  ).toBeNull();
  // After a later raise, Fitness refuses this build's loads and saves.
  expect(
    await check(
      answer(200, { highest: 6, minimum: 6, deployment: null, database }),
    ),
  ).toBe(
    "https://fitness.bent.build/api/contract serves records contract 6 and later, and this build declares 5. Build from a commit that declares 6 or later.",
  );
  expect(
    await check(
      answer(200, { highest: 4, minimum: 4, deployment: null, database }),
    ),
  ).toBe(
    "https://fitness.bent.build/api/contract understands records contract 4, and this build declares 5. Release the website that understands it first.",
  );
  // Releases before the endpoint answer "not found".
  expect(await check(answer(404))).toBe(
    "https://fitness.bent.build/api/contract answered 404.",
  );
  expect(await check(answer(503, { error: "unavailable" }))).toContain(
    "answered 503",
  );
  expect(await check(answer(307))).toContain("redirected");
  // Only a valid range counts.
  for (const body of [
    { highest: "5", minimum: 4 },
    { highest: 5 },
    { highest: 5, minimum: 4.5 },
    { highest: 4, minimum: 5, deployment: null, database },
    { highest: 5, minimum: 0, deployment: null, database },
    { highest: 5, minimum: 4, deployment: 7 },
    { highest: 5, minimum: 4, database },
    { highest: 5, minimum: 4, deployment: null },
    { highest: 5, minimum: 4, deployment: null, database: "production" },
    { highest: 5, minimum: 4, deployment: "", database },
    { highest: 5, minimum: 4, deployment: "production", database },
    { highest: 5, minimum: 4, deployment: "dpl_a b", database },
    { highest: 5, minimum: 4, deployment: null, database, nonce: "x" },
    { highest: 5, minimum: 4, deployment: null, database, schema: "" },
    { highest: 5, minimum: 4, deployment: null, database, schema: 5 },
    [5, 4],
  ])
    expect(await check(answer(200, body))).toBe(
      "https://fitness.bent.build/api/contract didn't report a valid records contract range.",
    );
  expect(
    await check(() => Promise.resolve(new Response("<html>", { status: 200 }))),
  ).toBe("https://fitness.bent.build/api/contract didn't answer with JSON.");
  expect(await check(() => Promise.reject(new TypeError("offline")))).toBe(
    "https://fitness.bent.build/api/contract didn't answer.",
  );
});

test("a sample is one 200 reply with a valid range, answered in time", async () => {
  expect(
    await sampleContract(
      origin,
      answer(200, { highest: 5, minimum: 4, deployment: "dpl_a", database }),
    ),
  ).toEqual({
    ok: true,
    range: {
      highest: 5,
      minimum: 4,
      deployment: "dpl_a",
      database,
      nonce: null,
      schema: null,
    },
  });
  // A deployment that reports the raise nonce and its schema.
  expect(
    contractRange({
      highest: 5,
      minimum: 4,
      deployment: null,
      database,
      nonce: database,
      schema: "public",
    }),
  ).toMatchObject({ nonce: database, schema: "public" });
  // Outside Vercel the deployment is null. A deployment from before the
  // raise nonce reports neither it nor its schema.
  expect(
    contractRange({ highest: 5, minimum: 5, deployment: null, database }),
  ).toEqual({
    highest: 5,
    minimum: 5,
    deployment: null,
    database,
    nonce: null,
    schema: null,
  });
  const silent = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) =>
      init.signal?.addEventListener("abort", () =>
        reject(new Error("timed out")),
      ),
    );
  expect(await sampleContract(origin, silent, 20)).toEqual({
    ok: false,
    fact: "https://fitness.bent.build/api/contract didn't answer.",
  });
});
