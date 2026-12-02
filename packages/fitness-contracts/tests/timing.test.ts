import { describe, expect, test } from "bun:test";
import { createWorkout, defaultSettings } from "../src/domain";
import type { Workout } from "../src/domain";
import {
  applyRestLength,
  elapsedSeconds,
  formatDuration,
  hasRemainingSets,
  remainingRest,
  restChoices,
  suggestedRest,
} from "../src/timing";

const settings = defaultSettings("2026-01-05", "UTC");
function fresh(): Workout {
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  return createWorkout(settings, routine, "2026-01-05", false, []);
}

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

  test("applyRestLength updates remaining exercises and preserves completed ones", () => {
    const base = fresh();
    const firstRest = base.exercises[0]?.prescription.rest ?? 120;
    const withFirstDone: Workout = {
      ...base,
      exercises: base.exercises.map((exercise, i) =>
        i === 0
          ? {
              ...exercise,
              sets: exercise.sets.map((set) => ({ ...set, done: true })),
            }
          : exercise,
      ),
    };
    const updated = applyRestLength(withFirstDone, 90);
    expect(updated.exercises[0]?.prescription.rest).toBe(firstRest);
    for (const exercise of updated.exercises.slice(1))
      expect(exercise.prescription.rest).toBe(90);
    expect(suggestedRest(updated)).toBe(90);
    expect(hasRemainingSets(updated)).toBe(true);
    expect(applyRestLength(updated, 90)).toBe(updated);
  });

  test("applyRestLength leaves finished-set workouts untouched and clamps bounds", () => {
    const base = fresh();
    const clampedLow = applyRestLength(base, 5);
    expect(clampedLow.exercises[0]?.prescription.rest).toBe(15);
    const clampedHigh = applyRestLength(base, 999);
    expect(clampedHigh.exercises[0]?.prescription.rest).toBe(600);

    const allDone: Workout = {
      ...base,
      exercises: base.exercises.map((exercise) => ({
        ...exercise,
        sets: exercise.sets.map((set) => ({ ...set, done: true })),
      })),
    };
    expect(hasRemainingSets(allDone)).toBe(false);
    expect(applyRestLength(allDone, 90)).toBe(allDone);
  });

  test("restChoices keeps initial prescribed rests alongside common choices", () => {
    const base = fresh();
    const initial = base.exercises.map((e) => e.prescription.rest);
    const updated = applyRestLength(base, 90);
    const choices = restChoices(updated, initial);
    expect(choices).toEqual([...choices].sort((a, b) => a - b));
    for (const value of [30, 60, 90, 120, 180, ...initial])
      expect(choices).toContain(value);
  });
});
