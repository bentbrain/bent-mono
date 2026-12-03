import type { Workout } from "./domain";

type SetEntry = Workout["exercises"][number]["sets"][number];

const defaultRestChoices = [30, 60, 90, 120, 180] as const;

export function formatDuration(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(value / 60);
  const remainder = String(value % 60).padStart(2, "0");
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${remainder}`
    : `${minutes}:${remainder}`;
}
export function elapsedSeconds(startedAt: string, now: number) {
  return Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
}
export function remainingRest(restUntil: number | null, now: number) {
  return Math.max(0, Math.ceil(((restUntil ?? 0) - now) / 1000));
}

function clampRest(seconds: number) {
  return Math.min(600, Math.max(15, Math.round(seconds)));
}

/** Parses a persisted rest override (15–600 whole seconds), or null if absent or invalid. */
export function parseRestOverride(raw: string | null | undefined) {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) && seconds >= 15 && seconds <= 600
    ? seconds
    : null;
}

/** The rest duration in seconds to start after a set: the workout override if set, else the exercise prescription. */
export function restDurationForSet(
  prescribedRest: number,
  restOverride?: number | null,
) {
  return restOverride != null ? clampRest(restOverride) : prescribedRest;
}

/** The rest of the current exercise, else the last exercise's rest, else 2 minutes. */
export function suggestedRest(workout: Workout) {
  return (
    workout.exercises.find((exercise) =>
      exercise.sets.some((set) => !set.done && !set.skipped),
    )?.prescription.rest ??
    workout.exercises.at(-1)?.prescription.rest ??
    120
  );
}

/** Label for the picker option that follows each exercise's prescribed rest. */
export function prescribedRestLabel(seconds: number) {
  return `Prescribed (${formatDuration(seconds)})`;
}

/** Rest lengths to choose from: common lengths, every prescribed rest in the workout and any chosen override, shortest first. */
export function restChoices(workout: Workout, override?: number | null) {
  return [
    ...new Set([
      ...defaultRestChoices,
      ...workout.exercises.map((exercise) => exercise.prescription.rest),
      ...(override != null ? [clampRest(override)] : []),
    ]),
  ].sort((a, b) => a - b);
}

/**
 * Applies a set action (Controlled, Done or Skip) to the workout as saved.
 * Marking a set Done that wasn't done starts the exercise's rest, at the
 * workout's chosen length when it has one, while the logger runs the rest
 * timer.
 */
export function applySetChange(
  workout: Workout,
  exerciseIndex: number,
  setIndex: number,
  change: Partial<SetEntry>,
  options: { startRest: boolean; now: number; restSeconds?: number | null },
): Workout {
  const exercise = workout.exercises[exerciseIndex];
  const set = exercise?.sets[setIndex];
  const startsRest =
    options.startRest && change.done === true && set !== undefined && !set.done;
  return {
    ...workout,
    restUntil:
      startsRest && exercise
        ? options.now +
          restDurationForSet(exercise.prescription.rest, options.restSeconds) *
            1000
        : workout.restUntil,
    exercises: workout.exercises.map((item, i) =>
      i !== exerciseIndex
        ? item
        : {
            ...item,
            sets: item.sets.map((value, j) =>
              j === setIndex ? { ...value, ...change } : value,
            ),
          },
    ),
  };
}
