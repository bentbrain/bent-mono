import { expect, test } from "bun:test";
import { requiredContract } from "../src/app";
import {
  defaultSettings,
  scheduled,
  settingsId,
  settingsSchema,
} from "../src/domain";
import { planChanges, reviewPlan, storePlan } from "../src/proposal";
import {
  parseRunPlan,
  runDraft,
  runDistanceGoal,
  structuredRunSchema,
} from "../src/running";
import { planWeek, saveRunPlan, weekDays } from "../src/week";

const monday = "2026-11-30";
const tuesday = "2026-12-01";
const thursday = "2026-12-03";
const settings = settingsSchema.parse({
  ...defaultSettings(monday, "UTC"),
  schedule: ["rest", "run", "rest", "run", "rest", "rest", "rest"],
});
const intervals = structuredRunSchema.parse({
  name: "Track repeats",
  steps: [
    { name: "Warm up", metric: "time", target: 600 },
    {
      name: "Fast",
      metric: "distance",
      target: 400,
      pace: { fast: 270, slow: 285 },
    },
    { name: "Jog", metric: "time", target: 90 },
  ],
});
const tempo = { ...intervals, name: "Tempo run" };

test("the editors round-trip ordered steps, including target pace", () => {
  const draft = runDraft(intervals);
  expect(parseRunPlan(draft.name, draft.steps).run).toEqual(intervals);
  expect(
    parseRunPlan(
      draft.name,
      draft.steps.map((step) => ({
        ...step,
        fast: "5:15",
        slow: "4:50",
      })),
    ).error,
  ).toContain("faster first");
});

test("day overrides win over recurring runs and week reorganisation moves their steps", () => {
  const weekly = saveRunPlan(settings, tuesday, monday, [], true, intervals);
  if ("error" in weekly) throw new Error(weekly.error);
  const dated = saveRunPlan(
    weekly.settings,
    thursday,
    monday,
    [],
    false,
    tempo,
  );
  if ("error" in dated) throw new Error(dated.error);
  expect(requiredContract(dated.settings)).toBe(6);
  expect(scheduled(dated.settings, tuesday).run).toEqual(intervals);
  expect(scheduled(dated.settings, thursday).run).toEqual(tempo);
  const days = weekDays(monday);
  const order = days.map((day) =>
    day === tuesday ? thursday : day === thursday ? tuesday : day,
  );
  const swapped = planWeek(
    { settings: dated.settings, revision: 1 },
    { data: dated.settings, revision: 1 },
    days,
    order,
    monday,
    [],
  );
  if ("error" in swapped) throw new Error(swapped.error);
  expect(scheduled(swapped.settings, tuesday).run).toEqual(tempo);
  expect(scheduled(swapped.settings, thursday).run).toEqual(intervals);
  expect(scheduled(swapped.settings, "2026-12-08").run).toEqual(intervals);
});

test("a running-only proposal keeps current routines and unrelated dated overrides", () => {
  const current = settingsSchema.parse({
    ...settings,
    routines: settings.routines.map((routine) => ({
      ...routine,
      exercises: routine.exercises.map((exercise) => ({
        ...exercise,
        id: "old-movement",
      })),
    })),
    dayPlans: { [tuesday]: { type: "rest", routine: null } },
  });
  const proposal = storePlan({
    summary: "Progress the distance each week.",
    goal: "Finish a trail relay",
    weeklyRuns: { Thursday: intervals },
    datedRuns: { "2026-12-10": tempo },
  });
  const reviewed = reviewPlan(current, proposal, monday);
  if (!reviewed.ok) throw new Error(JSON.stringify(reviewed.errors));
  expect(reviewed.settings.routines).toEqual(current.routines);
  expect(reviewed.settings.dayPlans?.[tuesday]).toEqual(
    current.dayPlans?.[tuesday],
  );
  expect(scheduled(reviewed.settings, thursday).run).toEqual(intervals);
  expect(scheduled(reviewed.settings, "2026-12-10").run).toEqual(tempo);
  expect(reviewed.settings.goal).toBe("Finish a trail relay");
  const run = {
    kind: "run" as const,
    date: "2026-12-10",
    minutes: 20,
    distanceKm: 3,
    notes: "",
  };
  const blocked = reviewPlan(current, proposal, monday, [
    {
      data: run,
      revision: 1,
      id: settingsId,
      updatedAt: "2026-12-10T00:00:00Z",
    },
  ]);
  expect(blocked.ok).toBe(false);
});

test("the planned halfway distance can be set for a mixed run or inferred for distance steps", () => {
  const draft = runDraft(intervals);
  expect(runDistanceGoal(intervals)).toBeUndefined();
  expect(
    parseRunPlan(draft.name, draft.steps, "5.125").run?.distanceGoalMetres,
  ).toBe(5125);
  expect(parseRunPlan(draft.name, draft.steps, "5.0004").error).toContain(
    "three decimal",
  );
  const distanceOnly = {
    ...intervals,
    steps: intervals.steps.filter((step) => step.metric === "distance"),
  };
  expect(runDistanceGoal(distanceOnly)).toBe(400);
  expect(runDistanceGoal({ ...distanceOnly, distanceGoalMetres: 5000 })).toBe(
    5000,
  );
});

test("converting a dated run to weekly replaces the override and clearing a date restores its repeating plan", () => {
  const datedRest = settingsSchema.parse({
    ...settings,
    dayPlans: { [tuesday]: { type: "rest", routine: null } },
  });
  const weekly = saveRunPlan(datedRest, tuesday, monday, [], true, intervals);
  if ("error" in weekly) throw new Error(weekly.error);
  expect(scheduled(weekly.settings, tuesday).run).toEqual(intervals);
  const dated = saveRunPlan(weekly.settings, tuesday, monday, [], false, tempo);
  if ("error" in dated) throw new Error(dated.error);
  const reset = saveRunPlan(dated.settings, tuesday, monday, [], false, null);
  if ("error" in reset) throw new Error(reset.error);
  expect(scheduled(reset.settings, tuesday).run).toEqual(intervals);
  const converted = saveRunPlan(
    dated.settings,
    tuesday,
    monday,
    [],
    true,
    tempo,
  );
  if ("error" in converted) throw new Error(converted.error);
  expect(converted.settings.dayPlans?.[tuesday]).toBeUndefined();
  expect(scheduled(converted.settings, tuesday).run).toEqual(tempo);
});

test("the owner sees which recurring sessions a proposal adds or removes", () => {
  const current = settingsSchema.parse({
    ...settings,
    weeklyRuns: { Tuesday: intervals },
  });
  const proposal = storePlan({
    summary: "Switch the weekly run.",
    weeklyRuns: { Thursday: tempo },
  });
  const check = reviewPlan(current, proposal, monday);
  if (!check.ok) throw new Error(JSON.stringify(check.errors));
  const changes = planChanges(current, proposal, check.settings);
  expect(changes).toEqual([
    {
      label: "Every Tuesday",
      from: expect.stringContaining("Track repeats"),
      to: "No structured run",
    },
    {
      label: "Every Thursday",
      from: "No structured run",
      to: expect.stringContaining("Tempo run"),
    },
  ]);
});
