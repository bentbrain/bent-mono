import { expect, test } from "bun:test";
import { appContract } from "@bent/fitness-contracts";
import {
  declaredContract,
  recordsContractProblem,
} from "../scripts/records-contract";

const origin = "https://fitness.bent.build";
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

test("production must understand the records contract the build declares", async () => {
  const check = (
    fetcher: Parameters<typeof recordsContractProblem>[0]["fetcher"],
  ) => recordsContractProblem({ origin, declared: 5, fetcher });
  expect(await check(answer(200, { highest: 5, minimum: 4 }))).toBeNull();
  expect(await check(answer(200, { highest: 6, minimum: 5 }))).toBeNull();
  expect(await check(answer(200, { highest: 4, minimum: 4 }))).toBe(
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
  expect(await check(answer(200, { highest: "5" }))).toContain(
    "didn't report the highest records contract",
  );
  expect(await check(() => Promise.reject(new TypeError("offline")))).toContain(
    "couldn't be reached",
  );
});
