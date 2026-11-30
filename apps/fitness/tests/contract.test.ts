import { afterEach, expect, test } from "bun:test";
import { appContract } from "@bent/fitness-contracts";
import { fencedName } from "../src/server/fence";
import {
  ContractAhead,
  PageOutdated,
  OtherAccount,
  ReaderOutdated,
  forPage,
  highestAppContract,
  leastAppContract,
  pageContract,
  pageDecision,
  pageLoad,
  pageSave,
  requireQueuedFor,
  requireReader,
  servedContract,
  setMinimumAppContractForTests,
} from "../src/server/contract";

afterEach(() => setMinimumAppContractForTests());

const request = {
  operationId: "00000000-0000-4000-8000-0000000000a1",
  id: "00000000-0000-4000-8000-0000000000a2",
  revision: 0,
  data: {
    kind: "weight" as const,
    date: "2026-11-30",
    kg: 80,
  },
};

test("a stored contract is served from the lowest this deployment handles, and a newer one is refused", () => {
  expect(highestAppContract).toBe(appContract);
  expect(highestAppContract).toBe(5);
  expect(servedContract(1)).toBe(4);
  expect(servedContract(4)).toBe(4);
  expect(servedContract(5)).toBe(5);
  // A contract a later release stored may use fields this one would drop.
  expect(() => servedContract(6)).toThrow(ContractAhead);
  expect(new ContractAhead()).toBeInstanceOf(ReaderOutdated);
  expect(leastAppContract()).toBe(4);
  setMinimumAppContractForTests(2);
  expect(leastAppContract()).toBe(2);
});

test("pages that send no records contract read contract 4", () => {
  expect(pageLoad.parse(undefined)).toBeUndefined();
  expect(pageSave.parse(request)).toEqual({
    request,
    contract: undefined,
    owner: undefined,
  });
  expect(pageContract(undefined)).toBe(4);
  expect(() => requireReader(pageContract(undefined), 4)).not.toThrow();
  expect(() => requireReader(pageContract(undefined), 5)).toThrow(
    ReaderOutdated,
  );
});

test("pages built for the minimum contract or newer load and save", () => {
  expect(pageLoad.parse({ contract: 5 })).toEqual({ contract: 5 });
  expect(pageSave.parse({ request, contract: 5 })).toEqual({
    request,
    contract: 5,
  });
  expect(() => pageSave.parse({ request, contract: 0 })).toThrow();
  // Pages name the account each change was queued for.
  expect(pageSave.parse({ request, contract: 5, owner: "user_a" })).toEqual({
    request,
    contract: 5,
    owner: "user_a",
  });
  expect(() => pageSave.parse({ request, contract: 5, owner: "" })).toThrow();
  expect(() => requireReader(5, 5)).not.toThrow();
  expect(() => requireReader(6, 5)).not.toThrow();
  // Work without a reader, such as an assistant's, has no page to refuse.
  expect(() => requireReader(undefined, 5)).not.toThrow();
});

test("older pages are asked to reload", async () => {
  const id = "00000000-0000-4000-8000-0000000000a3";
  // Pages from releases that sent no contract decide without one.
  const earlier = pageDecision.parse({ id, decision: "dismissed" });
  expect(earlier.contract).toBeUndefined();
  const current = pageDecision.parse({
    id,
    decision: "accepted",
    reviewedRevision: 3,
    contract: 5,
  });
  expect(current.contract).toBe(5);
  expect(() =>
    pageDecision.parse({ id, decision: "dismissed", extra: true }),
  ).toThrow();
  const outdated = forPage(() => {
    requireReader(pageContract(earlier.contract), 5);
    return Promise.resolve();
  });
  await expect(outdated).rejects.toThrow(PageOutdated);
  await expect(outdated).rejects.toThrow(
    "Fitness has been updated. Reload this page to keep syncing.",
  );
  expect(await forPage(() => Promise.resolve("loaded"))).toBe("loaded");
  await expect(
    forPage(() => Promise.reject(new Error("other"))),
  ).rejects.toThrow("other");
});

test("tables keep their own names up to contract 4 and take the contract's after", () => {
  expect(fencedName("fitness_records", 4)).toBe("fitness_records");
  expect(fencedName("fitness_operations", 1)).toBe("fitness_operations");
  expect(fencedName("fitness_plan_proposals", 5)).toBe(
    "fitness_plan_proposals_c5",
  );
  for (const contract of [0, -1, 4.5, Number.NaN])
    expect(() => fencedName("fitness_records", contract)).toThrow(
      "A records contract is a positive whole number.",
    );
});

test("a save queued for another account is refused, and one that names none is accepted", () => {
  expect(() => requireQueuedFor("user_a", "user_a")).not.toThrow();
  expect(() => requireQueuedFor("user_a", undefined)).not.toThrow();
  expect(() => requireQueuedFor("user_b", "user_a")).toThrow(
    new OtherAccount(),
  );
  expect(new OtherAccount().message).toBe(
    "This change was made in another account, so it wasn't saved. It stays in this browser until that account signs in here.",
  );
});
