import { recordedWorkout } from "@bent/fitness-contracts/week";
import { describe, expect, test } from "bun:test";
import { createWorkout, defaultSettings, regularSessionId } from "@bent/fitness-contracts/domain";
import type { Entity, RecordEntry } from "@bent/fitness-contracts/domain";
import {
  activeWorkout,
  boardLabel,
  editStatus,
  isDay,
  parseRun,
  planAction,
  planRoutine,
  rotationNote,
  runForm,
  runSummary,
  saveStatus,
  segmentIndexAtOffset,
  segmentIndexAtPosition,
  finishedActivities,
  workoutProgress,
} from "../src/screens/week/logic";

// Synthetic plan: Monday 23 Nov 2026 starts a week of
// Strength A, run, Strength B, rest, Strength A, run, rest.
const monday = "2026-11-23";
const settings = defaultSettings(monday, "UTC");
const routineA = settings.routines[0]!;
const routineB = settings.routines[1]!;

let counter = 0;
function record(data: Entity, revision = 1): RecordEntry {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    revision,
    data,
    updatedAt: "2026-11-23T08:00:00.000Z",
  };
}
function finishedWorkout(date: string, routine = routineA) {
  const workout = createWorkout(settings, routine, date, true, []);
  return { ...workout, finishedAt: `${date}T09:00:00.000Z` };
}
const run = (date: string, minutes = 30, distanceKm = 5): Entity => ({
  kind: "run",
  date,
  minutes,
  distanceKm,
  notes: "",
});

describe("days", () => {
  test("isDay accepts calendar days only", () => {
    expect(isDay("2026-11-27")).toBe(true);
    expect(isDay("2026-02-30")).toBe(false);
    expect(isDay("")).toBe(false);
    expect(isDay(undefined)).toBe(false);
  });

  test("boardLabel splits strength routine names", () => {
    expect(boardLabel("strength", "Strength A")).toEqual(["Strength", "A"]);
    expect(boardLabel("strength", "Legs")).toEqual(["Legs", ""]);
    expect(boardLabel("run", "Easy run")).toEqual(["Run", ""]);
    expect(boardLabel("rest", "Rest")).toEqual(["Rest", ""]);
  });
});

describe("workouts", () => {
  test("activeWorkout finds the unfinished workout", () => {
    const open = record(createWorkout(settings, routineA, monday, true, []));
    expect(activeWorkout([record(finishedWorkout(monday)), open])?.id).toBe(open.id);
    expect(activeWorkout([record(finishedWorkout(monday))])).toBeUndefined();
  });

  test("workoutProgress counts done and skipped sets", () => {
    const workout = createWorkout(settings, routineA, monday, true, []);
    const [first, ...rest] = workout.exercises;
    if (!first) throw new Error("Routine has no exercises");
    const marked = {
      ...workout,
      exercises: [
        { ...first, sets: first.sets.map((set, index) => ({ ...set, done: index === 0, skipped: index === 1 })) },
        ...rest,
      ],
    };
    const total = workout.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0);
    expect(workoutProgress(marked)).toEqual({ handled: 2, total, fraction: 2 / total });
    expect(workoutProgress({ ...workout, exercises: [] }).fraction).toBe(0);
  });

  test("rotationNote lists the routines", () => {
    expect(rotationNote(settings)).toStartWith(
      "Repeating strength days take turns through Strength A, Strength B in calendar order.",
    );
  });

  test("saveStatus follows the sync state", () => {
    const base = { online: true, saving: false, error: "", pending: 0, ready: true };
    expect(saveStatus(base)).toBe("Saved");
    expect(saveStatus({ ...base, online: false })).toBe("Offline · pending on device");
    expect(saveStatus({ ...base, saving: true })).toBe("Saving…");
    expect(saveStatus({ ...base, error: "Failed" })).toBe("Needs attention");
    expect(saveStatus({ ...base, pending: 2 })).toBe("2 pending");
    expect(saveStatus({ ...base, ready: false })).toBe("Loading…");
  });
});

describe("workout plan page", () => {
  test("planRoutine uses the requested routine or the day's plan", () => {
    expect(planRoutine(settings, "2026-11-23")?.routine.id).toBe(routineA.id);
    expect(planRoutine(settings, "2026-11-23", routineB.id)?.routine.id).toBe(routineB.id);
    expect(planRoutine(settings, "2026-11-24")).toBeUndefined();
    expect(planRoutine(settings, "2026-11-24", routineB.id)?.routine.id).toBe(routineB.id);
    expect(planRoutine(settings, "not-a-day", routineA.id)).toBeUndefined();
    expect(planRoutine(settings, "2026-11-23", "00000000-0000-4000-8000-0000000000ff")).toBeUndefined();
    expect(planRoutine(settings, "2026-11-23")?.intro).toBe(true);
  });

  test("a session link cannot fall back to a routine after that session was removed", () => {
    expect(planRoutine(settings, monday, routineA.id, regularSessionId)?.routine.id).toBe(routineA.id);
    expect(planRoutine(settings, monday, routineB.id, regularSessionId)).toBeUndefined();
    const secondId = "00000000-0000-4000-8000-000000000071";
    const remaining = {
      ...settings,
      dayPlans: { [monday]: { type: "rest" as const, routine: null } },
      extraSessions: { [monday]: [{ id: secondId, type: "strength" as const, routine: routineA }] },
    };
    expect(planRoutine(remaining, monday, routineA.id, regularSessionId)).toBeUndefined();
    expect(planRoutine(remaining, monday, routineA.id, secondId)?.routine.id).toBe(routineA.id);
  });

  test("recordedWorkout finds the finished workout for the routine and date", () => {
    const records = [
      record(finishedWorkout("2026-11-23")),
      record(createWorkout(settings, routineB, "2026-11-25", true, [])),
    ];
    expect(recordedWorkout(records, "2026-11-23", routineA.id)).toBeDefined();
    expect(recordedWorkout(records, "2026-11-23", routineB.id)).toBeUndefined();
    expect(recordedWorkout(records, "2026-11-25", routineB.id)).toBeUndefined();
  });

  test("planAction words today, past and future plans", () => {
    expect(planAction(settings, routineA, "2026-11-25", "2026-11-25", true)).toEqual({
      workoutDate: "2026-11-25",
      label: "Start workout",
      note: null,
    });
    const past = planAction(settings, routineA, "2026-11-23", "2026-11-25", true);
    expect(past.workoutDate).toBe("2026-11-23");
    expect(past.label).toBe("Log workout for Mon 23 Nov 2026");
    expect(past.note).toBe(
      "Log workout opens a workout dated Mon 23 Nov 2026 for results you have already done. Do this workout today records it for Wed 25 Nov 2026.",
    );
    const future = planAction(settings, routineA, "2026-11-27", "2026-11-25", true);
    expect(future.workoutDate).toBe("2026-11-25");
    expect(future.label).toBe("Do this workout today");
    expect(future.note).toBe("This starts Strength A now and records it for today, Wed 25 Nov 2026.");
  });

  test("planAction explains a change between introduction and full sets", () => {
    // The introduction lasts two weeks from 23 Nov, so 7 Dec uses full sets.
    expect(planAction(settings, routineA, "2026-12-09", "2026-12-07", true).note).toEndWith(" Today uses full sets.");
    expect(planAction(settings, routineA, "2026-12-09", "2026-11-25", false).note).toEndWith(
      " Today is in your introduction weeks, so each exercise has up to 2 sets.",
    );
  });
});

describe("recording a run", () => {
  const today = "2026-11-25";

  test("parseRun accepts a completed run", () => {
    expect(parseRun({ date: "2026-11-24", minutes: "32.5", distance: "5,2", notes: "Easy" }, today)).toEqual({
      run: { kind: "run", date: "2026-11-24", minutes: 32.5, distanceKm: 5.2, notes: "Easy" },
    });
    expect(parseRun({ date: today, minutes: "20", distance: "0", notes: "" }, today)).toHaveProperty("run");
  });

  test("parseRun rejects missing or out-of-range values", () => {
    const error = { error: "Enter a valid date, duration and distance." };
    expect(parseRun({ date: today, minutes: "", distance: "5", notes: "" }, today)).toEqual(error);
    expect(parseRun({ date: today, minutes: "0", distance: "5", notes: "" }, today)).toEqual(error);
    expect(parseRun({ date: today, minutes: "1441", distance: "5", notes: "" }, today)).toEqual(error);
    expect(parseRun({ date: today, minutes: "30", distance: "", notes: "" }, today)).toEqual(error);
    expect(parseRun({ date: today, minutes: "30", distance: "501", notes: "" }, today)).toEqual(error);
    expect(parseRun({ date: today, minutes: "30", distance: "-1", notes: "" }, today)).toEqual(error);
    expect(parseRun({ date: "today", minutes: "30", distance: "5", notes: "" }, today)).toEqual(error);
    expect(parseRun({ date: today, minutes: "30", distance: "5", notes: "x".repeat(2001) }, today)).toEqual(error);
  });

  test("parseRun rejects a future date", () => {
    expect(parseRun({ date: "2026-11-26", minutes: "30", distance: "5", notes: "" }, today)).toEqual({
      error: "Record a run on Wed 25 Nov 2026 or an earlier date.",
    });
  });

  test("runForm starts a new run no later than today", () => {
    expect(runForm(undefined, "2026-11-28", today)).toEqual({ date: today, minutes: "", distance: "", notes: "" });
    expect(runForm(undefined, "2026-11-24", today).date).toBe("2026-11-24");
    const saved = { kind: "run" as const, date: "2026-11-20", minutes: 30, distanceKm: 4.5, notes: "Park" };
    expect(runForm(saved, "2026-11-20", today)).toEqual({
      date: "2026-11-20",
      minutes: "30",
      distance: "4.5",
      notes: "Park",
    });
    expect(runSummary(saved)).toBe("Fri 20 Nov 2026 · 30 min · 4.5 km");
  });

  test("editStatus compares the opened version with the saved one", () => {
    const data = run("2026-11-24");
    const opened = { id: "00000000-0000-4000-8000-000000000999", revision: 2, data };
    expect(editStatus(undefined, undefined)).toBe("current");
    expect(editStatus(opened, { revision: 2, data: { ...data } })).toBe("current");
    expect(editStatus(opened, { revision: 3, data })).toBe("changed");
    expect(editStatus(opened, { revision: 2, data: run("2026-11-24", 40) })).toBe("changed");
    expect(editStatus(opened, { revision: 3, data: null })).toBe("removed");
    expect(editStatus(opened, undefined)).toBe("removed");
  });

  test("segmentIndexAtPosition maps touch ratios proportionally across run steps", () => {
    const segments = [{ fraction: 0.25 }, { fraction: 0.5 }, { fraction: 0.25 }];
    expect(segmentIndexAtPosition(segments, -0.1)).toBe(0);
    expect(segmentIndexAtPosition(segments, 0.1)).toBe(0);
    expect(segmentIndexAtPosition(segments, 0.3)).toBe(1);
    expect(segmentIndexAtPosition(segments, 0.74)).toBe(1);
    expect(segmentIndexAtPosition(segments, 0.76)).toBe(2);
    expect(segmentIndexAtPosition(segments, 1.5)).toBe(2);
    expect(segmentIndexAtPosition([], 0.5)).toBe(0);
  });

  test("segmentIndexAtOffset hit-tests measured segment bounds before falling back to fractions", () => {
    const segments = [{ fraction: 0.9 }, { fraction: 0.05 }, { fraction: 0.05 }];
    // Rendered with min-widths and 2px gaps in a 100px track: seg0=0..76, seg1=78..88, seg2=90..100.
    const bounds = [
      { x: 0, width: 76 },
      { x: 78, width: 10 },
      { x: 90, width: 10 },
    ];
    expect(segmentIndexAtOffset(bounds, 40, segments, 100)).toBe(0);
    // Offset 82 would map to segment 0 by raw fraction (0.82 < 0.9), but hits measured segment 1.
    expect(segmentIndexAtOffset(bounds, 82, segments, 100)).toBe(1);
    // Offset in the 2px gap between seg1 (center 83) and seg2 (center 95) picks the closer segment.
    expect(segmentIndexAtOffset(bounds, 88.8, segments, 100)).toBe(1);
    expect(segmentIndexAtOffset(bounds, 89.2, segments, 100)).toBe(2);
    expect(segmentIndexAtOffset(bounds, 94, segments, 100)).toBe(2);
    // Unmeasured bounds fall back to proportional fractions.
    expect(segmentIndexAtOffset([], 92, segments, 100)).toBe(1);
  });
});

test("an activity shown under an upper-case workout ID stays once Fitness returns the ID in lower case", () => {
  const upper = "0A1B2C3D-4E5F-4A6B-8C7D-8E9FA0B1C2D3";
  const entry = (id: string, finishedAt: string | null = null) => ({
    id,
    revision: 1,
    updatedAt: "2026-01-05T08:00:00.000Z",
    data: { ...finishedWorkout("2026-01-05"), finishedAt },
  });
  expect(finishedActivities([upper], [entry(upper.toLowerCase())])).toEqual([]);
  expect(finishedActivities([upper, "w2"], [entry(upper.toLowerCase(), "2026-01-05T08:00:00.000Z")])).toEqual([
    upper,
    "w2",
  ]);
});
