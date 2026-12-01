import {
  addDays,
  loadTypeOf,
  mondayOf,
  scheduledSessions,
  trainingRecords,
  linkedExerciseId,
} from "./domain";
import type { Exercise, RecordEntry, Settings, Workout } from "./domain";
import type { LoadType } from "./catalogue";

export type WeekSummary = {
  monday: string;
  strength: { done: number; planned: number };
  runs: { done: number; planned: number };
};

/**
 * Planned and completed sessions for each week, oldest first. Planned counts
 * use the repeating week from the plan start date; completed counts use
 * corrected results, so a removed workout does not count.
 */
export function weeklySummary(
  settings: Settings,
  records: RecordEntry[],
  today: string,
  weeks: number,
): WeekSummary[] {
  const activity = new Map<string, { strength: number; runs: number }>();
  for (const record of trainingRecords(records)) {
    const data = record.data;
    if (data.kind !== "run" && !(data.kind === "workout" && data.finishedAt))
      continue;
    const day = activity.get(data.date) ?? { strength: 0, runs: 0 };
    if (data.kind === "run") day.runs++;
    else day.strength++;
    activity.set(data.date, day);
  }
  const current = mondayOf(today);
  return Array.from({ length: weeks }, (_, index) => {
    const monday = addDays(current, (index - weeks + 1) * 7);
    const summary: WeekSummary = {
      monday,
      strength: { done: 0, planned: 0 },
      runs: { done: 0, planned: 0 },
    };
    for (let offset = 0; offset < 7; offset++) {
      const day = addDays(monday, offset);
      // Days before the plan start date had no plan.
      const done = activity.get(day);
      for (const plan of scheduledSessions(settings, day)) {
        if (day < settings.startDate && !plan.id) continue;
        if (plan.type === "strength") summary.strength.planned++;
        if (plan.type === "run") summary.runs.planned++;
      }
      summary.strength.done += done?.strength ?? 0;
      summary.runs.done += done?.runs ?? 0;
    }
    return summary;
  });
}

/** One completed session's best set for an exercise. */
export type StrengthPoint = {
  date: string;
  /** The workout record the session comes from, which stays the same when it's corrected. */
  workoutId?: string;
  /** Heaviest completed load in kilograms. Zero for timed exercises. */
  loadKg: number;
  /** Reps or seconds at that load. Sided exercises use the weaker side. */
  value: number;
};
export type StrengthSeries = {
  /** Exercise ID, measurement and sides. Variants are never mixed. */
  key: string;
  name: string;
  mode: Exercise["mode"];
  side: boolean;
  /** How the series' weights were recorded. */
  load: LoadType;
  points: StrengthPoint[];
};

/** The best completed set. Bands record no weight, so they rank by reps. */
function bestSet(exercise: Workout["exercises"][number], band: boolean) {
  let best: { loadKg: number; value: number } | undefined;
  for (const done of exercise.sets) {
    if (!done.done) continue;
    const set = band ? { ...done, loadKg: 0 } : done;
    const value = exercise.prescription.side
      ? Math.min(set.value, set.right ?? 0)
      : set.value;
    if (
      !best ||
      set.loadKg > best.loadKg ||
      (set.loadKg === best.loadKg && value > best.value)
    )
      best = { loadKg: set.loadKg, value };
  }
  return best;
}

/**
 * The best completed set per session for each exercise, grouped by exercise,
 * measurement and sides, oldest session first. Corrections replace or hide
 * their original workouts.
 */
export function strengthSeries(
  records: RecordEntry[],
  links?: Settings["exerciseLinks"],
): StrengthSeries[] {
  const workouts = trainingRecords(records)
    .flatMap((record) =>
      record.data.kind === "workout" && record.data.finishedAt
        ? [{ id: record.id, workout: record.data }]
        : [],
    )
    .sort(
      (a, b) =>
        a.workout.date.localeCompare(b.workout.date) ||
        (a.workout.finishedAt ?? "").localeCompare(b.workout.finishedAt ?? ""),
    );
  const series = new Map<string, StrengthSeries>();
  for (const { id: workoutId, workout } of workouts) {
    // One point per series in a workout: an exercise listed twice, or a
    // custom exercise and the catalogue entry it switched to, keep the
    // better set.
    const session = new Map<string, StrengthPoint>();
    for (const exercise of workout.exercises) {
      const p = exercise.prescription;
      const load = loadTypeOf(p);
      const best = bestSet(exercise, load === "band");
      if (!best) continue;
      // A weighed exercise recorded with a load type other than the one it
      // would have without one charts apart. Timed holds record seconds
      // whatever the load type, so they keep one chart.
      // A custom exercise switched to a catalogue entry charts with it.
      const id = linkedExerciseId(p, links);
      const implicit = loadTypeOf({ id, mode: p.mode });
      const key = `${id}:${p.mode}:${p.side ? "sides" : "single"}${
        load === implicit || p.mode === "seconds" ? "" : `:${load}`
      }`;
      const entry = series.get(key) ?? {
        key,
        name: p.name,
        mode: p.mode,
        side: p.side,
        load,
        points: [],
      };
      entry.name = p.name;
      const earlier = session.get(key);
      if (!earlier) {
        const point = { date: workout.date, workoutId, ...best };
        session.set(key, point);
        entry.points.push(point);
      } else if (
        best.loadKg > earlier.loadKg ||
        (best.loadKg === earlier.loadKg && best.value > earlier.value)
      ) {
        earlier.loadKg = best.loadKg;
        earlier.value = best.value;
      }
      series.set(key, entry);
    }
  }
  return [...series.values()].sort(
    (a, b) =>
      (b.points.at(-1)?.date ?? "").localeCompare(
        a.points.at(-1)?.date ?? "",
      ) || a.name.localeCompare(b.name),
  );
}

/** The latest weigh-in for each date, oldest first. */
export function dailyWeights(records: RecordEntry[]) {
  const byDate = new Map<string, { id: string; date: string; kg: number }>();
  for (const record of records)
    if (record.data.kind === "weight")
      byDate.set(record.data.date, {
        id: record.id,
        date: record.data.date,
        kg: record.data.kg,
      });
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

const mean = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * The average of the latest seven weigh-ins and, once there are more than
 * seven, the change from the average of the seven before them.
 */
export function weightTrend(daily: { date: string; kg: number }[]) {
  const latest = daily.slice(-7);
  const before = daily.slice(-14, -7);
  return {
    average: latest.length ? mean(latest.map((w) => w.kg)) : null,
    count: latest.length,
    change:
      latest.length && before.length
        ? mean(latest.map((w) => w.kg)) - mean(before.map((w) => w.kg))
        : null,
    comparedCount: before.length,
  };
}
