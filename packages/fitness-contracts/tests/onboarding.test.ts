import { expect, test } from "bun:test";
import { settingsSchema } from "../src/domain";
import { firstPlan } from "../src/onboarding";

test("sets up a valid starter plan with the chosen goal and units", () => {
  const plan = firstPlan("Australia/Brisbane", "  Get stronger  ", "lb");
  expect(settingsSchema.parse(plan)).toMatchObject({
    goal: "Get stronger",
    units: "lb",
    timezone: "Australia/Brisbane",
  });
  expect(firstPlan("Australia/Brisbane", "  ", "kg")).toBeNull();
  expect(firstPlan("Australia/Brisbane", "a".repeat(161), "kg")).toBeNull();
});
