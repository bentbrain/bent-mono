import { describe, expect, test } from "bun:test";
import { createWorkout, defaultSettings } from "../src/domain";
import {
  applySetChange,
  elapsedSeconds,
  formatDuration,
  parseRestOverride,
  prescribedRestLabel,
  remainingRest,
  restChoices,
  restDurationForSet,
  suggestedRest,
} from "../src/timing";

const settings = defaultSettings("2026-01-05", "UTC");

describe("workout timing and rest rules", () => {
  test("formats durations and calculates elapsed and remaining rest", () => {
    const start = "2026-01-05T08:00:00.000Z";
    const now = Date.parse(start);
    expect(elapsedSeconds(start, now + 7200500)).toBe(7200);
    expect(elapsedSeconds(start, now - 1000)).toBe(0);
    expect(remainingRest(now + 120000, now + 1001)).toBe(119);
    expect(remainingRest(now + 120000, now + 121000)).toBe(0);
    expect(remainingRest(null, now)).toBe(0);
    expect(formatDuration(75)).toBe("1:15");
    expect(formatDuration(3661)).toBe("1:01:01");
  });

  test("parseRestOverride validates persisted override values and restDurationForSet applies them", () => {
    expect(parseRestOverride("90")).toBe(90);
    expect(parseRestOverride("15")).toBe(15);
    expect(parseRestOverride("600")).toBe(600);
    expect(parseRestOverride("14")).toBeNull();
    expect(parseRestOverride("601")).toBeNull();
    expect(parseRestOverride("90.5")).toBeNull();
    expect(parseRestOverride("")).toBeNull();
    expect(parseRestOverride(null)).toBeNull();

    expect(restDurationForSet(75, null)).toBe(75);
    expect(restDurationForSet(75, undefined)).toBe(75);
    expect(restDurationForSet(75, 90)).toBe(90);
    expect(restDurationForSet(75, 5)).toBe(15);
    expect(restDurationForSet(75, 999)).toBe(600);
  });

  test("restChoices preserves the workout's original prescribed rests without mutating them", () => {
    const routine = settings.routines[0];
    if (!routine) throw new Error("Missing routine");
    const customRoutine = {
      ...routine,
      exercises: routine.exercises.map((exercise, index) =>
        index === 0 ? { ...exercise, rest: 75 } : exercise,
      ),
    };
    const base = createWorkout(
      settings,
      customRoutine,
      "2026-01-05",
      false,
      [],
    );
    expect(suggestedRest(base)).toBe(75);
    expect(prescribedRestLabel(75)).toBe("Prescribed (1:15)");
    const choices = restChoices(base, 90);
    expect(choices).toEqual([...choices].sort((a, b) => a - b));
    for (const value of [30, 60, 75, 90, 120, 180])
      expect(choices).toContain(value);
    expect(choices).not.toContain(105);
    expect(base.exercises[0]?.prescription.rest).toBe(75);
  });
});

describe("marking a set Done", () => {
  const workout = createWorkout(
    settings,
    settings.routines[0]!,
    "2026-01-05",
    false,
    [],
  );
  const rest = workout.exercises[0]!.prescription.rest;

  test("starts the exercise's rest once, from the saved workout", () => {
    const done = applySetChange(
      workout,
      0,
      0,
      { done: true, skipped: false },
      { startRest: true, now: 1000 },
    );
    expect(done.restUntil).toBe(1000 + rest * 1000);
    expect(done.exercises[0]!.sets[0]!.done).toBe(true);
    // The set is already done in the saved workout, as after another tab
    // marked it, so its rest doesn't start again.
    const again = applySetChange(
      { ...done, restUntil: 5 },
      0,
      0,
      { done: true },
      { startRest: true, now: 9000 },
    );
    expect(again.restUntil).toBe(5);
  });

  test("uses the chosen rest length and leaves other actions alone", () => {
    const chosen = applySetChange(
      workout,
      1,
      0,
      { done: true },
      { startRest: true, now: 1000, restSeconds: 90 },
    );
    expect(chosen.restUntil).toBe(1000 + 90 * 1000);
    expect(chosen.exercises[1]!.prescription.rest).toBe(
      workout.exercises[1]!.prescription.rest,
    );
    for (const change of [{ controlled: true }, { skipped: true }]) {
      expect(
        applySetChange(workout, 0, 0, change, { startRest: true, now: 1000 })
          .restUntil,
      ).toBe(workout.restUntil);
    }
    // Corrections and history edits don't run the rest timer.
    expect(
      applySetChange(
        workout,
        0,
        0,
        { done: true },
        { startRest: false, now: 1000 },
      ).restUntil,
    ).toBe(workout.restUntil);
  });
});
