import { expect, test } from "bun:test";
import { requiredContract } from "../src/app";
import {
  defaultSettings,
  scheduled,
  settingsId,
  settingsSchema,
} from "../src/domain";
import {
  planChanges,
  proposalRunSchedule,
  reviewPlan,
  storePlan,
} from "../src/proposal";
import {
  formatRunClock,
  formatRunSummaryStats,
  parseRunPlan,
  runDraft,
  runDistanceGoal,
  runTimeline,
  runTimelineFromDraft,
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

test("runTimeline sizes mixed steps proportionally, classifies effort zones and compresses repeats", () => {
  const workout = structuredRunSchema.parse({
    name: "5x800m intervals",
    steps: [
      {
        name: "Warm up",
        metric: "time",
        target: 600,
        pace: { fast: 360, slow: 390 },
      },
      {
        name: "Fast",
        metric: "distance",
        target: 800,
        pace: { fast: 255, slow: 265 },
      },
      {
        name: "Jog recovery",
        metric: "time",
        target: 120,
        pace: { fast: 405, slow: 435 },
      },
      {
        name: "Fast",
        metric: "distance",
        target: 800,
        pace: { fast: 255, slow: 265 },
      },
      {
        name: "Jog recovery",
        metric: "time",
        target: 120,
        pace: { fast: 405, slow: 435 },
      },
      {
        name: "Fast",
        metric: "distance",
        target: 800,
        pace: { fast: 255, slow: 265 },
      },
      {
        name: "Cool down",
        metric: "time",
        target: 480,
        pace: { fast: 375, slow: 405 },
      },
    ],
  });
  const timeline = runTimeline(workout);
  expect(timeline.segments).toHaveLength(7);
  const sum = timeline.segments.reduce((acc, seg) => acc + seg.fraction, 0);
  expect(sum).toBeCloseTo(1, 5);
  expect(timeline.segments[0]?.zone).toBe("warmup");
  expect(timeline.segments[1]?.zone).toBe("fast");
  expect(timeline.segments[2]?.zone).toBe("recovery");
  expect(timeline.segments[6]?.zone).toBe("warmup");
  expect(timeline.segments[1]?.repeatLabel).toBe("Rep 1 of 3");
  expect(timeline.segments[2]?.repeatLabel).toBe("After rep 1");
  expect(timeline.segments[5]?.repeatLabel).toBe("Rep 3 of 3");
  expect(timeline.groups).toHaveLength(3);
  expect(timeline.groups[1]?.repeats).toBe(3);
  expect(timeline.formula).toBe(
    "Warm up 10 min → 3 × Fast 800 m (Jog recovery 2 min between) → Cool down 8 min",
  );
  expect(timeline.peakZone).toBe("fast");
  expect(timeline.estimatedSeconds).toBeGreaterThan(1800);
  expect(timeline.estimatedDistanceMetres).toBeGreaterThan(5000);
  expect(formatRunSummaryStats(timeline)).toContain("km");
  expect(formatRunSummaryStats(timeline)).toContain("min");
  expect(formatRunClock(65)).toBe("1:05");
  expect(formatRunClock(3665)).toBe("1:01:05");
});

test("runTimeline handles unpaced distance runs, pyramids and partial editor drafts", () => {
  const pyramid = structuredRunSchema.parse({
    name: "Distance ladder",
    steps: [
      { name: "Warm up", metric: "distance", target: 1000 },
      { name: "Fast", metric: "distance", target: 400 },
      { name: "Walk", metric: "distance", target: 200 },
      { name: "Fast", metric: "distance", target: 800 },
      { name: "Cool down", metric: "distance", target: 1000 },
    ],
  });
  const timeline = runTimeline(pyramid);
  expect(timeline.distanceMetres).toBe(3400);
  expect(timeline.exactSeconds).toBeUndefined();
  expect(timeline.estimatedSeconds).toBeUndefined();
  expect(timeline.segments[0]?.fraction).toBeCloseTo(1000 / 3400, 4);
  expect(formatRunSummaryStats(timeline)).toBe("3.4 km");

  const draft = runDraft(pyramid);
  draft.steps.push({
    id: "incomplete",
    name: "",
    metric: "time",
    target: "",
    fast: "",
    slow: "",
  });
  const preview = runTimelineFromDraft(draft.name, draft.steps, draft.distance);
  expect(preview?.timeline.segments).toHaveLength(5);
  expect(preview?.stepMap).toEqual([0, 1, 2, 3, 4]);
});

test("proposalRunSchedule separates a multi-week dated block from ongoing repeating runs without doubling", () => {
  const proposal = storePlan({
    summary: "Two-week 5K build then maintenance.",
    weeklyRuns: { Tuesday: tempo, Thursday: intervals },
    datedRuns: {
      "2026-12-01": intervals,
      "2026-12-03": tempo,
      "2026-12-08": intervals,
      "2026-12-10": tempo,
    },
  });
  const reviewed = reviewPlan(settings, proposal, monday);
  if (!reviewed.ok) throw new Error(JSON.stringify(reviewed.errors));
  const view = proposalRunSchedule(
    settings,
    proposal,
    monday,
    reviewed.settings,
  );
  expect(view.mode).toBe("dated-block");
  expect(view.datedRange).toEqual({
    start: "2026-12-01",
    end: "2026-12-10",
    count: 4,
    weekSpan: 2,
  });
  expect(view.weeks).toHaveLength(2);
  expect(view.weeks[0]?.runs.map((r) => r.date)).toEqual([
    "2026-12-01",
    "2026-12-03",
  ]);
  expect(view.allWeeklyAfterBlock).toBe(true);
  expect(view.handoffDate).toBe("2026-12-15");
  expect(
    view.weekly.map((w) => [
      w.weekday,
      w.firstEffectiveDate,
      w.startsAfterBlock,
    ]),
  ).toEqual([
    ["Tuesday", "2026-12-15", true],
    ["Thursday", "2026-12-17", true],
  ]);
});

test("proposalRunSchedule handles hybrid overrides, weekly-only, compact dated and removed weekly runs", () => {
  // Hybrid: dated Tuesdays for 2 weeks + repeating Thursday from Week 1.
  const hybrid = storePlan({
    summary: "Dated Tuesdays plus weekly Thursday.",
    weeklyRuns: { Thursday: tempo },
    datedRuns: {
      "2026-12-01": intervals,
      "2026-12-08": intervals,
    },
  });
  const hybridCheck = reviewPlan(settings, hybrid, monday);
  if (!hybridCheck.ok) throw new Error(JSON.stringify(hybridCheck.errors));
  const hybridView = proposalRunSchedule(
    settings,
    hybrid,
    monday,
    hybridCheck.settings,
  );
  expect(hybridView.mode).toBe("dated-block");
  expect(hybridView.allWeeklyAfterBlock).toBe(false);
  expect(hybridView.weekly[0]?.firstEffectiveDate).toBe("2026-12-03");
  expect(hybridView.weekly[0]?.startsAfterBlock).toBe(false);
  // Both Tuesday (dated) and Thursday (weekly) show inside Week 1.
  expect(hybridView.weeks[0]?.runs.map((r) => [r.date, r.source])).toEqual([
    ["2026-12-01", "dated"],
    ["2026-12-03", "weekly"],
  ]);

  // Weekly-only + removal of an existing weekly run.
  const currentWithTue = settingsSchema.parse({
    ...settings,
    weeklyRuns: { Tuesday: intervals },
  });
  const switchWeekly = storePlan({
    summary: "Move structured run to Thursday.",
    weeklyRuns: { Thursday: tempo },
  });
  const switchCheck = reviewPlan(currentWithTue, switchWeekly, monday);
  if (!switchCheck.ok) throw new Error(JSON.stringify(switchCheck.errors));
  const switchView = proposalRunSchedule(
    currentWithTue,
    switchWeekly,
    monday,
    switchCheck.settings,
  );
  expect(switchView.mode).toBe("weekly-only");
  expect(switchView.weekly.map((w) => [w.weekday, w.status])).toEqual([
    ["Tuesday", "removed"],
    ["Thursday", "added"],
  ]);

  // Weekly + 1 dated race override.
  const raceOverride = storePlan({
    summary: "Weekly tempo plus one race day.",
    weeklyRuns: { Tuesday: tempo },
    datedRuns: { "2026-12-03": intervals },
  });
  const raceCheck = reviewPlan(settings, raceOverride, monday);
  if (!raceCheck.ok) throw new Error(JSON.stringify(raceCheck.errors));
  expect(
    proposalRunSchedule(settings, raceOverride, monday, raceCheck.settings)
      .mode,
  ).toBe("weekly-with-overrides");

  // Single dated run only.
  const oneOff = storePlan({
    summary: "One track session.",
    datedRuns: { "2026-12-01": intervals },
  });
  const oneOffCheck = reviewPlan(settings, oneOff, monday);
  if (!oneOffCheck.ok) throw new Error(JSON.stringify(oneOffCheck.errors));
  expect(
    proposalRunSchedule(settings, oneOff, monday, oneOffCheck.settings).mode,
  ).toBe("dated-compact");
});
