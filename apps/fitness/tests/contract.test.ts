import { afterEach, expect, test } from "bun:test";
import {
  PageOutdated,
  pageCurrent,
  pageDecision,
  pageLoad,
  pageSave,
  requireCurrentPage,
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

test("pages that send no records contract read contract 4", () => {
  expect(pageLoad.parse(undefined)).toBeUndefined();
  expect(pageSave.parse(request)).toEqual({ request, contract: undefined });
  setMinimumAppContractForTests(4);
  expect(pageCurrent(undefined)).toBe(true);
  setMinimumAppContractForTests(5);
  expect(pageCurrent(undefined)).toBe(false);
  expect(pageCurrent(4)).toBe(false);
});

test("pages built for the minimum contract or newer load and save", () => {
  expect(pageLoad.parse({ contract: 5 })).toEqual({ contract: 5 });
  expect(pageSave.parse({ request, contract: 5 })).toEqual({
    request,
    contract: 5,
  });
  expect(() => pageSave.parse({ request, contract: 0 })).toThrow();
  setMinimumAppContractForTests(5);
  expect(pageCurrent(5)).toBe(true);
  expect(pageCurrent(6)).toBe(true);
});

test("older pages can't load or decide plan proposals", () => {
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
  setMinimumAppContractForTests(5);
  expect(() => requireCurrentPage(earlier.contract)).toThrow(PageOutdated);
  expect(() => requireCurrentPage(4)).toThrow(
    "Fitness has been updated. Reload this page to keep syncing.",
  );
  expect(() => requireCurrentPage(current.contract)).not.toThrow();
});
