import type { Settings, Workout } from "./domain";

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

/** Whether the workout still has at least one unhandled set. */
export function hasRemainingSets(workout: Workout) {
  return workout.exercises.some((exercise) =>
    exercise.sets.some((set) => !set.done && !set.skipped),
  );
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

function prescribedRests(workout: Workout, settings?: Settings) {
  if (!settings) return [];
  const dayRoutine = settings.dayPlans?.[workout.date]?.routine;
  const routines = [
    ...(settings.extraSessions?.[workout.date] ?? []).flatMap((session) =>
      session.type === "strength" &&
      (session.id === workout.planSessionId ||
        session.routine.id === workout.routineId)
        ? [session.routine]
        : [],
    ),
    ...(dayRoutine && dayRoutine.id === workout.routineId ? [dayRoutine] : []),
    ...settings.routines.filter((routine) => routine.id === workout.routineId),
  ];
  return routines.flatMap((routine) =>
    routine.exercises.map((exercise) => exercise.rest),
  );
}

/** Rest lengths to choose from: common lengths, every prescribed rest and any kept session rests, shortest first. */
export function restChoices(
  workout: Workout,
  settings?: Settings,
  extra: readonly number[] = [],
) {
  return [
    ...new Set([
      ...defaultRestChoices,
      ...prescribedRests(workout, settings),
      ...extra,
      ...workout.exercises.map((exercise) => exercise.prescription.rest),
    ]),
  ].sort((a, b) => a - b);
}

/**
 * Sets the rest length for every exercise in this workout that still has
 * unhandled sets, so marking a set Done uses the chosen rest.
 */
export function applyRestLength(workout: Workout, seconds: number): Workout {
  const rest = Math.min(600, Math.max(15, Math.round(seconds)));
  if (!hasRemainingSets(workout)) return workout;
  let changed = false;
  const exercises = workout.exercises.map((exercise) => {
    if (
      !exercise.sets.some((set) => !set.done && !set.skipped) ||
      exercise.prescription.rest === rest
    )
      return exercise;
    changed = true;
    return { ...exercise, prescription: { ...exercise.prescription, rest } };
  });
  return changed ? { ...workout, exercises } : workout;
}
