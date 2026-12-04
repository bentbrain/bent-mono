import { expect, test } from "bun:test";
import { requiredContract } from "../src/app";
import {
  addDays,
  defaultSettings,
  maximumExtraSessions,
  recordBodyLimit,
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
  speaksOnWatch,
  structuredRunSchema,
  watchSpeechContract,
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

test("extra proposals keep dated strength and existing additions and check the combined limit", () => {
  const routine = settings.routines[0]!;
  const existing = {
    type: "run",
    id: "00000000-0000-4000-8000-000000000001",
    run: tempo,
  } as const;
  const current = settingsSchema.parse({
    ...settings,
    dayPlans: { [monday]: { type: "strength", routine } },
    extraSessions: { [monday]: [existing] },
  });
  const plan = storePlan({
    summary: "Keep the strength session and add strides.",
    additionalSessions: { [monday]: [{ type: "run", run: intervals }] },
  });
  const checked = reviewPlan(current, plan, monday);
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  expect(checked.settings.dayPlans).toEqual(current.dayPlans);
  expect(checked.settings.extraSessions?.[monday]?.[0]).toEqual(existing);
  expect(
    proposalRunSchedule(current, plan, monday, checked.settings).weeks[0]
      ?.runs[0],
  ).toMatchObject({
    alongsideLabels: [routine.name, tempo.name],
    run: intervals,
  });
  expect(reviewPlan(current, plan, tuesday)).toMatchObject({
    ok: false,
    errors: [
      {
        path: `additionalSessions.${monday}`,
        message: "Choose today or a future date.",
      },
    ],
  });
  const tooMany = storePlan({
    summary: "Too many additions for one date.",
    additionalSessions: {
      [monday]: Array.from({ length: maximumExtraSessions }, () => ({
        type: "run",
        run: intervals,
      })),
    },
  });
  expect(reviewPlan(current, tooMany, monday)).toMatchObject({
    ok: false,
    errors: [{ path: `additionalSessions.${monday}` }],
  });
});

test("a proposal too large to sync names its additional sessions", () => {
  const long = structuredRunSchema.parse({
    name: "L".repeat(80),
    steps: Array.from({ length: 40 }, (_, index) => ({
      name: `${index}`.padEnd(80, "s"),
      metric: "time",
      target: 60,
    })),
  });
  const extraSessions: Record<string, object[]> = {};
  const room = recordBodyLimit - 1024;
  for (let day = 1; ; day++) {
    const next = {
      ...extraSessions,
      [addDays(monday, -day)]: [
        { id: crypto.randomUUID(), type: "run", run: long },
      ],
    };
    if (JSON.stringify({ ...settings, extraSessions: next }).length > room)
      break;
    Object.assign(extraSessions, next);
  }
  const current = settingsSchema.parse({ ...settings, extraSessions });
  const plan = storePlan({
    summary: "Add long runs.",
    additionalSessions: {
      [monday]: Array.from({ length: maximumExtraSessions }, () => ({
        type: "run",
        run: long,
      })),
    },
  });
  expect(reviewPlan(current, plan, monday)).toMatchObject({
    ok: false,
    errors: [{ path: "additionalSessions" }],
  });
});

test("duration warnings use the dated strength session's effective sets", () => {
  const fullSetsDate = "2026-12-21";
  const plan = storePlan({
    summary: "Train rows now and after the introduction.",
    additionalSessions: Object.fromEntries(
      [monday, fullSetsDate].map((date) => [
        date,
        [
          {
            type: "strength",
            routine: {
              name: "Rows",
              exercises: [{ id: "row", sets: 5, min: 10, max: 12, rest: 300 }],
            },
          },
        ],
      ]),
    ),
  });
  const checked = reviewPlan({ ...settings, sessionMinutes: 15 }, plan, monday);
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  expect(checked.warnings).toEqual([
    {
      path: `additionalSessions.${fullSetsDate}.0.routine`,
      message: "Rows takes about 35 minutes, longer than the 15 available.",
    },
  ]);
});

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
  // Decimal keypads in many regions type a comma.
  expect(
    parseRunPlan(draft.name, draft.steps, "5,5").run?.distanceGoalMetres,
  ).toBe(5500);
  expect(
    parseRunPlan(draft.name, draft.steps, ".5").run?.distanceGoalMetres,
  ).toBe(500);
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

test("runTimeline compresses 2-rep intervals and preserves exact metre and short duration precision", () => {
  const twoReps = structuredRunSchema.parse({
    name: "Two repeats",
    steps: [
      { name: "Warm up", metric: "time", target: 600 },
      {
        name: "Fast",
        metric: "distance",
        target: 400,
        pace: { fast: 250, slow: 260 },
      },
      { name: "Jog recovery", metric: "time", target: 90 },
      {
        name: "Fast",
        metric: "distance",
        target: 400,
        pace: { fast: 250, slow: 260 },
      },
      { name: "Cool down", metric: "time", target: 480 },
    ],
  });
  const timeline = runTimeline(twoReps);
  expect(timeline.groups).toHaveLength(3);
  expect(timeline.groups[1]?.repeats).toBe(2);
  expect(timeline.formula).toBe(
    "Warm up 10 min → 2 × Fast 400 m (Jog recovery 90 sec between) → Cool down 8 min",
  );
  expect(timeline.segments[1]?.repeatLabel).toBe("Rep 1 of 2");
  expect(timeline.segments[2]?.repeatLabel).toBe("After rep 1");
  expect(timeline.segments[3]?.repeatLabel).toBe("Rep 2 of 2");

  // An easier step around a harder one is a warm-up and cool-down.
  const sandwich = runTimeline(
    structuredRunSchema.parse({
      name: "Tempo",
      steps: [
        { name: "Easy", metric: "distance", target: 1000 },
        { name: "Tempo", metric: "distance", target: 3000 },
        { name: "Easy", metric: "distance", target: 1000 },
      ],
    }),
  );
  expect(sandwich.formula).toBe("Easy 1 km → Tempo 3 km → Easy 1 km");
  expect(sandwich.segments.map((segment) => segment.repeatLabel)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);

  // Two hill repeats with a jog back between them keep their rep labels.
  const hills = runTimeline(
    structuredRunSchema.parse({
      name: "Hills",
      steps: [
        { name: "Hill", metric: "distance", target: 400 },
        { name: "Jog back", metric: "time", target: 120 },
        { name: "Hill", metric: "distance", target: 400 },
      ],
    }),
  );
  expect(hills.segments.map((segment) => segment.repeatLabel)).toEqual([
    "Rep 1 of 2",
    "After rep 1",
    "Rep 2 of 2",
  ]);

  const exactMetres = structuredRunSchema.parse({
    name: "Exact targets",
    steps: [
      { name: "First", metric: "distance", target: 1001 },
      { name: "Second", metric: "distance", target: 1004 },
    ],
  });
  const exactTimeline = runTimeline(exactMetres);
  expect(exactTimeline.segments[0]?.targetText).toBe("1.001 km");
  expect(exactTimeline.segments[1]?.targetText).toBe("1.004 km");
  expect(formatRunSummaryStats(exactTimeline)).toBe("2.005 km");

  const tinyTimed = structuredRunSchema.parse({
    name: "Tiny run",
    distanceGoalMetres: 1,
    steps: [{ name: "Sprint", metric: "time", target: 1 }],
  });
  expect(formatRunSummaryStats(runTimeline(tinyTimed))).toBe("1 m · 1 sec");

  const ninetySec = structuredRunSchema.parse({
    name: "Short timed run",
    steps: [{ name: "Easy", metric: "time", target: 90 }],
  });
  expect(formatRunSummaryStats(runTimeline(ninetySec))).toBe("1 min 30 sec");

  const fortyTinyMetres = structuredRunSchema.parse({
    name: "Forty 1 m steps",
    steps: Array.from({ length: 40 }, () => ({
      name: "Easy",
      metric: "distance" as const,
      target: 1,
      pace: { fast: 360, slow: 360 },
    })),
  });
  const fortyTimeline = runTimeline(fortyTinyMetres);
  expect(fortyTimeline.estimatedSeconds).toBe(14);
  expect(formatRunSummaryStats(fortyTimeline)).toBe("40 m · ~14 sec");

  const hourAndHalfMin = structuredRunSchema.parse({
    name: "Long timed run",
    steps: [{ name: "Easy", metric: "time", target: 3630 }],
  });
  expect(formatRunSummaryStats(runTimeline(hourAndHalfMin))).toBe("1 h 30 sec");
});

test("proposalRunSchedule respects occupied overrides, excludes past weekday runs, searches past 60 overrides and names removed day types", () => {
  // Occupied Tuesday override preserved by acceptance pushes first effective weekly Tuesday to next week.
  const currentWithOccupied = settingsSchema.parse({
    ...settings,
    weeklyRuns: { Tuesday: intervals, Thursday: tempo },
    dayPlans: { [tuesday]: { type: "rest", routine: null } },
  });
  const hybrid = storePlan({
    summary: "New strength and run schedule.",
    schedule: ["strength", "run", "rest", "strength", "rest", "rest", "rest"],
    routines: settings.routines.map((r) => ({
      name: r.name,
      exercises: r.exercises.map((e) => ({
        id: e.id,
        sets: e.sets,
        min: e.min,
        max: e.max,
        rest: e.rest,
      })),
    })),
    weeklyRuns: { Tuesday: tempo },
  });
  const recordedRun = {
    id: "00000000-0000-4000-8000-000000000010",
    revision: 1,
    updatedAt: "2026-12-01T00:00:00Z",
    data: {
      kind: "run" as const,
      date: tuesday,
      minutes: 25,
      distanceKm: 4,
      notes: "",
    },
  };
  const checked = reviewPlan(currentWithOccupied, hybrid, monday, [
    recordedRun,
  ]);
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  const view = proposalRunSchedule(
    currentWithOccupied,
    hybrid,
    monday,
    checked.settings,
    [recordedRun],
  );
  expect(
    view.weekly.find((w) => w.weekday === "Tuesday")?.firstEffectiveDate,
  ).toBe("2026-12-08");
  // Thursday became Strength, so removal names Strength rather than Easy run.
  const removedThu = view.weekly.find((w) => w.weekday === "Thursday");
  expect(removedThu?.status).toBe("removed");
  expect(removedThu?.resultingType).toBe("strength");
  expect(removedThu?.resultingTitle).toBe("Strength");

  // Past Tuesday in the opening week (when today is Wednesday) is excluded from Week 1 proposed runs.
  const wednesday = "2026-12-02";
  const midWeekPlan = storePlan({
    summary: "Dated Thursday plus weekly Tuesday.",
    weeklyRuns: { Tuesday: intervals },
    datedRuns: { "2026-12-03": tempo, "2026-12-10": tempo },
  });
  const midWeekCheck = reviewPlan(settings, midWeekPlan, wednesday);
  if (!midWeekCheck.ok) throw new Error(JSON.stringify(midWeekCheck.errors));
  const midWeekView = proposalRunSchedule(
    settings,
    midWeekPlan,
    wednesday,
    midWeekCheck.settings,
  );
  expect(midWeekView.weeks[0]?.runs.map((r) => r.date)).toEqual(["2026-12-03"]);
  expect(midWeekView.weeks[1]?.runs.map((r) => r.date)).toEqual([
    "2026-12-08",
    "2026-12-10",
  ]);

  // Searching beyond 60 consecutive weekly dated overrides finds the true post-block handoff date.
  const seventyWeeks: Record<string, typeof intervals> = {};
  for (let w = 0; w < 65; w++) {
    const d = new Date(Date.parse("2026-12-01T12:00:00Z") + w * 7 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    seventyWeeks[d] = intervals;
  }
  const longBlock = storePlan({
    summary: "65-week dated Tuesday progression.",
    weeklyRuns: { Tuesday: tempo },
    datedRuns: seventyWeeks,
  });
  const longCheck = reviewPlan(settings, longBlock, monday);
  if (!longCheck.ok) throw new Error(JSON.stringify(longCheck.errors));
  const longView = proposalRunSchedule(
    settings,
    longBlock,
    monday,
    longCheck.settings,
  );
  expect(longView.allWeeklyAfterBlock).toBe(true);
  expect(longView.handoffDate).toBe("2028-02-29");

  // Reactivating a stored weekly run by flipping Rest -> Run via schedule includes it in dated weeks and totals.
  const oneKm = structuredRunSchema.parse({
    name: "Exact 1001 m",
    steps: [{ name: "Easy", metric: "distance", target: 1001 }],
  });
  const dormantWeekly = settingsSchema.parse({
    ...settings,
    schedule: ["rest", "rest", "rest", "run", "rest", "rest", "rest"],
    weeklyRuns: { Tuesday: oneKm },
  });
  const reactivatePlan = storePlan({
    summary: "Restore Tuesday run day plus dated Thursdays.",
    schedule: ["strength", "run", "rest", "run", "rest", "rest", "rest"],
    routines: settings.routines.map((r) => ({
      name: r.name,
      exercises: r.exercises.map((e) => ({
        id: e.id,
        sets: e.sets,
        min: e.min,
        max: e.max,
        rest: e.rest,
      })),
    })),
    datedRuns: { "2026-12-03": oneKm, "2026-12-10": oneKm },
  });
  const reactivateCheck = reviewPlan(dormantWeekly, reactivatePlan, monday);
  if (!reactivateCheck.ok)
    throw new Error(JSON.stringify(reactivateCheck.errors));
  const reactivateView = proposalRunSchedule(
    dormantWeekly,
    reactivatePlan,
    monday,
    reactivateCheck.settings,
  );
  expect(reactivateView.weeks[0]?.runs.map((r) => [r.date, r.source])).toEqual([
    ["2026-12-01", "weekly"],
    ["2026-12-03", "dated"],
  ]);
  expect(reactivateView.weeks[0]?.totalDistanceMetres).toBe(2002);
  expect(reactivateView.weeks[0]?.distanceEstimated).toBe(false);

  // Weekly time estimates round after summing raw seconds, and overrides name what they actually replace.
  const oneMetrePaced = structuredRunSchema.parse({
    name: "1m paced",
    steps: [
      {
        name: "Easy",
        metric: "distance",
        target: 1,
        pace: { fast: 360, slow: 360 },
      },
    ],
  });
  const thirtySec = structuredRunSchema.parse({
    name: "30s run",
    steps: [{ name: "Easy", metric: "time", target: 30 }],
  });
  const sumPrecisionPlan = storePlan({
    summary: "Weekly Tuesday plus six 1m runs and a 30s run.",
    datedRuns: {
      "2026-11-30": oneMetrePaced,
      "2026-12-01": oneMetrePaced,
      "2026-12-02": oneMetrePaced,
      "2026-12-03": oneMetrePaced,
      "2026-12-04": oneMetrePaced,
      "2026-12-05": oneMetrePaced,
      "2026-12-06": thirtySec,
    },
  });
  const sumCheck = reviewPlan(settings, sumPrecisionPlan, monday);
  if (!sumCheck.ok) throw new Error(JSON.stringify(sumCheck.errors));
  const sumView = proposalRunSchedule(
    settings,
    sumPrecisionPlan,
    monday,
    sumCheck.settings,
  );
  // 6 * 0.36s + 30s = 32.16s -> rounds to 32s after aggregation (not 6 * 1s + 30s = 36s).
  expect(sumView.weeks[0]?.totalSeconds).toBe(32);
  expect(sumView.weeks[0]?.secondsEstimated).toBe(true);
  // Saturday in `settings` is normally Rest, not a repeating run.
  expect(
    sumView.weeks[0]?.runs.find((r) => r.date === "2026-12-05")?.replacesLabel,
  ).toBe("Rest on Saturday");

  // Delayed weekly run in weekly-only mode exposes delayedByOverrides and firstEffectiveDate.
  const existingOverrides = settingsSchema.parse({
    ...settings,
    dayPlans: {
      "2026-12-01": { type: "run", routine: null, run: intervals },
      "2026-12-08": { type: "run", routine: null, run: intervals },
    },
  });
  const weeklyDelayed = storePlan({
    summary: "Set weekly Tuesday tempo.",
    weeklyRuns: { Tuesday: tempo },
  });
  const delayedCheck = reviewPlan(existingOverrides, weeklyDelayed, monday);
  if (!delayedCheck.ok) throw new Error(JSON.stringify(delayedCheck.errors));
  const delayedView = proposalRunSchedule(
    existingOverrides,
    weeklyDelayed,
    monday,
    delayedCheck.settings,
  );
  expect(delayedView.mode).toBe("weekly-only");
  expect(delayedView.weekly[0]?.delayedByOverrides).toBe(true);
  expect(delayedView.weekly[0]?.firstEffectiveDate).toBe("2026-12-15");
});

test("a dated run replacing a moved session names that session", () => {
  const wednesday = "2026-12-02";
  const routine = settings.routines[0]!;
  const current = settingsSchema.parse({
    ...settings,
    dayPlans: { [wednesday]: { type: "strength", routine } },
  });
  const plan = storePlan({
    summary: "Add a tempo run",
    datedRuns: { [wednesday]: tempo },
  });
  const checked = reviewPlan(current, plan, monday, [], { stored: true });
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  expect(checked.settings.dayPlans?.[wednesday]?.type).toBe("run");
  const item = proposalRunSchedule(
    current,
    plan,
    monday,
    checked.settings,
  ).weeks[0]?.runs.find((run) => run.date === wednesday);
  expect(item?.replacesLabel).toBe(routine.name);
});

test("proposalRunSchedule counts repeating runs the proposal leaves alone and sizes bars by one measure", () => {
  const easyTime = structuredRunSchema.parse({
    name: "Easy 30",
    steps: [{ name: "Easy", metric: "time", target: 1800 }],
  });
  const long5k = structuredRunSchema.parse({
    name: "Steady 5K",
    steps: [
      {
        name: "Steady",
        metric: "distance",
        target: 5000,
        pace: { fast: 330, slow: 345 },
      },
    ],
  });
  const current = settingsSchema.parse({
    ...settings,
    weeklyRuns: { Tuesday: easyTime, Thursday: easyTime },
  });
  const dated = {
    summary: "Two weeks of steady Saturdays.",
    datedRuns: { "2026-12-05": long5k, "2026-12-12": long5k },
  };
  const totals = (plan: ReturnType<typeof storePlan>) => {
    const checked = reviewPlan(current, plan, monday);
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    return proposalRunSchedule(current, plan, monday, checked.settings);
  };
  const silent = totals(storePlan(dated));
  const resent = totals(
    storePlan({
      ...dated,
      weeklyRuns: { Tuesday: easyTime, Thursday: easyTime },
    }),
  );
  for (const view of [silent, resent]) {
    expect(view.weeks[0]?.runs.map(({ date }) => date)).toEqual([
      "2026-12-01",
      "2026-12-03",
      "2026-12-05",
    ]);
    expect(view.weeks[0]?.totalSeconds).toBe(
      resent.weeks[0]?.totalSeconds ?? -1,
    );
  }
  expect(silent.weeks[0]?.runs.map(({ source }) => source)).toEqual([
    "existing",
    "existing",
    "dated",
  ]);
  // Times for every run, so a 30-minute run and a 5 km run share one scale.
  expect(silent.barMeasure).toBe("seconds");
  const [easy, , steady] = silent.weeks[0]?.runs ?? [];
  expect(easy?.barValue).toBe(1800);
  expect(steady?.barValue).toBe(
    steady?.timeline.rawEstimatedSeconds ?? steady?.timeline.estimatedSeconds,
  );
  expect(silent.barMax).toBe(
    Math.max(...silent.weeks.flatMap((w) => w.runs.map((r) => r.barValue!))),
  );
  // Runs on dates before today stay out of the week.
  const later = proposalRunSchedule(current, storePlan(dated), "2026-12-02");
  expect(later.weeks[0]?.runs.map(({ date }) => date)).toEqual([
    "2026-12-03",
    "2026-12-05",
  ]);
});

test("proposalRunSchedule counts Easy runs without set steps and marks one-off existing runs", () => {
  const easyTime = structuredRunSchema.parse({
    name: "Easy 30",
    steps: [{ name: "Easy", metric: "time", target: 1800 }],
  });
  const long5k = structuredRunSchema.parse({
    name: "Steady 5K",
    steps: [{ name: "Steady", metric: "distance", target: 5000 }],
  });
  // Tuesday and Thursday are Easy runs with no steps; Friday has a run saved
  // for that date only.
  const current = settingsSchema.parse({
    ...settings,
    dayPlans: { "2026-12-04": { type: "run", routine: null, run: easyTime } },
  });
  const plan = storePlan({
    summary: "A steady Saturday.",
    datedRuns: { "2026-12-05": long5k },
  });
  const checked = reviewPlan(current, plan, monday);
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  const view = proposalRunSchedule(current, plan, monday, checked.settings);
  const week = view.weeks[0];
  expect(week?.openRuns.map(({ date, oneOff }) => [date, oneOff])).toEqual([
    ["2026-12-01", false],
    ["2026-12-03", false],
  ]);
  expect(
    week?.runs.map(({ date, source, oneOff }) => [date, source, oneOff]),
  ).toEqual([
    ["2026-12-04", "existing", true],
    ["2026-12-05", "dated", undefined],
  ]);
  // The Easy runs have no length, so the week shows no partial total.
  expect(week?.totalSeconds).toBeUndefined();
  expect(week?.totalDistanceMetres).toBeUndefined();
  // Additional runs the plan already has on a date count too, and an Easy
  // one leaves the total unknown.
  const extras = settingsSchema.parse({
    ...current,
    extraSessions: {
      "2026-12-02": [
        {
          id: "00000000-0000-4000-8000-0000000000e1",
          type: "run",
          run: easyTime,
        },
        { id: "00000000-0000-4000-8000-0000000000e2", type: "run" },
      ],
    },
  });
  const extrasChecked = reviewPlan(extras, plan, monday);
  if (!extrasChecked.ok) throw new Error(JSON.stringify(extrasChecked.errors));
  const extrasWeek = proposalRunSchedule(
    extras,
    plan,
    monday,
    extrasChecked.settings,
  ).weeks[0];
  // Saved additional runs sit beside the day's session, not in its place.
  expect(
    extrasWeek?.runs.map(({ date, source, oneOff, additional }) => [
      date,
      source,
      oneOff,
      additional,
    ]),
  ).toEqual([
    ["2026-12-02", "existing", true, true],
    ["2026-12-04", "existing", true, undefined],
    ["2026-12-05", "dated", undefined, undefined],
  ]);
  expect(
    extrasWeek?.openRuns.map(({ date, oneOff, additional }) => [
      date,
      oneOff,
      additional,
    ]),
  ).toEqual([
    ["2026-12-01", false, false],
    ["2026-12-02", true, true],
    ["2026-12-03", false, false],
  ]);
  expect(extrasWeek?.totalSeconds).toBeUndefined();
  // Easy runs before today stay out, like other runs.
  const later = proposalRunSchedule(
    current,
    plan,
    "2026-12-02",
    checked.settings,
  );
  expect(later.weeks[0]?.openRuns.map(({ date }) => date)).toEqual([
    "2026-12-03",
  ]);
});

test("whether Apple Watch speaks run cues needs records contract 9", () => {
  expect(speaksOnWatch(settings)).toBe(true);
  expect(requiredContract(settings)).toBeLessThan(watchSpeechContract);
  const quiet = settingsSchema.parse({ ...settings, watchSpeech: false });
  expect(speaksOnWatch(quiet)).toBe(false);
  expect(requiredContract(quiet)).toBe(watchSpeechContract);
  expect(requiredContract({ ...settings, watchSpeech: true })).toBe(
    watchSpeechContract,
  );
  expect(
    settingsSchema.safeParse({ ...settings, watchSpeech: "no" }).success,
  ).toBe(false);
});
