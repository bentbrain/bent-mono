import {
  displayLoad,
  formatShortDate,
  loadTypeWording,
  mondayOf,
  toKg,
  trainingRecords,
  weightSchema,
} from "@bent/fitness-contracts/domain";
import type { Entity, RecordEntry, Settings, Workout } from "@bent/fitness-contracts/domain";
import type { StrengthPoint, StrengthSeries, WeekSummary } from "@bent/fitness-contracts/progress";
import { runText } from "../../logic/format";
import { editStatus } from "../food/meals";
import type { Opened } from "../food/meals";
import type { PointLabel } from "../../ui/chartSelection";

type Units = Settings["units"];
type Count = WeekSummary["strength"];

/** A weight rounded to one decimal place, such as "80.4". */
export function roundedWeight(kg: number, units: Units) {
  return (Math.round(displayLoad(kg, units) * 10) / 10).toFixed(1);
}

/** A weight with its unit, such as "80.4 kg". */
export function shownWeight(kg: number, units: Units) {
  return `${roundedWeight(kg, units)} ${units}`;
}

/** "3/4" for a planned week, "2 done" when nothing was planned. */
export function countText(count: Count) {
  return count.planned ? `${count.done}/${count.planned}` : `${count.done} done`;
}

/** A week's sessions in words, for VoiceOver. */
export function countSpoken(count: Count, noun: "strength session" | "run") {
  const plural = (n: number) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  return count.planned ? `${count.done} of ${plural(count.planned)} done` : `${plural(count.done)} done`;
}

/** The weeks the Progress screen shows: from the plan start, or any with sessions. */
export function shownWeeks(weeks: WeekSummary[], startDate: string) {
  const start = mondayOf(startDate);
  return weeks.filter((week) => week.monday >= start || week.strength.done > 0 || week.runs.done > 0);
}

/** "18 Nov", the label for the week starting on that Monday. */
export const weekLabel = (monday: string) => formatShortDate(monday).slice(4);

export type WeekBar = { x: string; y: number; part: "strength" | "runs" | "open" };

/**
 * Stacked bars for each week, oldest first: completed strength sessions,
 * completed runs, then planned sessions not recorded.
 */
export function weekBars(weeks: WeekSummary[]): WeekBar[] {
  return weeks.flatMap((week) => {
    const x = weekLabel(week.monday);
    const open =
      Math.max(0, week.strength.planned - week.strength.done) + Math.max(0, week.runs.planned - week.runs.done);
    return [
      { x, y: week.strength.done, part: "strength" as const },
      { x, y: week.runs.done, part: "runs" as const },
      { x, y: open, part: "open" as const },
    ];
  });
}

/** One set result as the strength cards show it. */
export function pointText(point: StrengthPoint, series: StrengthSeries, units: Units) {
  const amount =
    series.mode === "seconds"
      ? `${point.value} s`
      : series.load === "band"
        ? `${point.value} reps`
        : `${displayLoad(point.loadKg, units)} ${units} × ${point.value}`;
  return series.side ? `${amount} each side` : amount;
}

/** A change in weight with its sign, such as "+0.4 kg"; "No change" when it rounds to zero. */
export function weightChange(kg: number, units: Units) {
  const shown = Math.round(displayLoad(Math.abs(kg), units) * 10) / 10;
  return shown ? `${kg > 0 ? "+" : "−"}${shown.toFixed(1)} ${units}` : "No change";
}

/** The change from one session to the next: the load when it changed, otherwise the reps or seconds. */
export function strengthChange(from: StrengthPoint, to: StrengthPoint, series: StrengthSeries, units: Units) {
  const signed = (value: number, unit: string) => `${value > 0 ? "+" : "−"}${Math.abs(value)} ${unit}`;
  if (series.mode === "reps") {
    const load = Math.round((displayLoad(to.loadKg, units) - displayLoad(from.loadKg, units)) * 100) / 100;
    if (load) return signed(load, units);
  }
  const delta = to.value - from.value;
  if (!delta) return "No change";
  if (series.mode === "seconds") return signed(delta, "s");
  return signed(delta, Math.abs(delta) === 1 ? "rep" : "reps");
}

/** The popover for each session on a strength card's chart: the best set and the change since the one before. */
export function strengthLabels(series: StrengthSeries, units: Units): PointLabel[] {
  return series.points.map((point, index) => {
    const previous = series.points[index - 1];
    return {
      title: formatShortDate(point.date),
      detail: [
        pointText(point, series, units),
        previous
          ? `${strengthChange(previous, point, series, units)} since ${formatShortDate(previous.date)}`
          : "First in this chart",
      ].join("\n"),
    };
  });
}

/**
 * The popover for each weigh-in: its value, the average of up to 7
 * weigh-ins ending on that date when `averages` are given, and the change
 * since the weigh-in before.
 */
export function weighInLabels(points: { date: string; kg: number }[], units: Units, averages?: number[]): PointLabel[] {
  return points.map((point, index) => {
    const previous = points[index - 1];
    const average = averages?.[index];
    const lines = [shownWeight(point.kg, units)];
    if (average !== undefined) lines.push(`Average of ${Math.min(index + 1, 7)}: ${shownWeight(average, units)}`);
    if (previous) lines.push(`${weightChange(point.kg - previous.kg, units)} since ${formatShortDate(previous.date)}`);
    return { title: formatShortDate(point.date), detail: lines.join("\n") };
  });
}

/** The popover for each week of the sessions chart, oldest first, as `weekBars` orders them. */
export function weekBarLabels(weeks: WeekSummary[]): PointLabel[] {
  return weeks.map((week) => {
    const open =
      Math.max(0, week.strength.planned - week.strength.done) + Math.max(0, week.runs.planned - week.runs.done);
    const lines = [`Strength ${countText(week.strength)}`, `Runs ${countText(week.runs)}`];
    if (open) lines.push(`${open} planned, not recorded`);
    return { title: `Week of ${weekLabel(week.monday)}`, detail: lines.join("\n") };
  });
}

/** What a strength card measures, how it changed and the values it charts. */
export function strengthSummary(series: StrengthSeries, units: Units) {
  const first = series.points[0];
  const latest = series.points.at(-1);
  if (!first || !latest) return null;
  const byLoad = series.mode === "reps" && series.points.some((point) => point.loadKg !== first.loadKg);
  const measure =
    series.mode === "seconds"
      ? "Longest completed hold"
      : byLoad
        ? `Heaviest completed set, ${loadTypeWording(series.load, units).unit}`
        : series.load === "band"
          ? "Reps with a band"
          : `Reps at ${displayLoad(first.loadKg, units)} ${loadTypeWording(series.load, units).unit}`;
  let change = "";
  if (series.points.length > 1) {
    if (byLoad) {
      const delta = displayLoad(latest.loadKg, units) - displayLoad(first.loadKg, units);
      change = delta ? `${delta > 0 ? "+" : ""}${Math.round(delta * 100) / 100} ${units}` : "No change";
    } else {
      const delta = latest.value - first.value;
      change = delta ? `${delta > 0 ? "+" : ""}${delta} ${series.mode === "seconds" ? "s" : "reps"}` : "No change";
    }
  }
  return {
    first,
    latest,
    measure,
    change,
    chip: `${series.mode === "seconds" ? "Timed" : `Reps · ${loadTypeWording(series.load, units).tag}`}${series.side ? " · each side" : ""}`,
    values: series.points.map((point) => (byLoad ? displayLoad(point.loadKg, units) : point.value)),
    spoken: `${series.name}: ${measure}, ${series.points.length} sessions from ${pointText(first, series, units)} to ${pointText(latest, series, units)}.`,
  };
}

/** The averages comparison under the Progress bodyweight summary. */
export function trendText(trend: { change: number | null; comparedCount: number }, units: Units) {
  if (trend.change === null) return "Record more than 7 weigh-ins to compare averages.";
  const sign = trend.change > 0 ? "+" : trend.change < 0 ? "−" : "±";
  return `${sign}${shownWeight(Math.abs(trend.change), units)} compared with the ${trend.comparedCount} weigh-in${trend.comparedCount === 1 ? "" : "s"} before.`;
}

export type Session = { id: string; data: Workout | Extract<RecordEntry["data"], { kind: "run" }> };

/** Completed workouts and runs with corrections applied, newest first. */
export function recentSessions(records: RecordEntry[], limit: number): Session[] {
  return trainingRecords(records)
    .flatMap((record): Session[] =>
      (record.data.kind === "workout" && record.data.finishedAt) || record.data.kind === "run"
        ? [{ id: record.id, data: record.data }]
        : [],
    )
    .sort((a, b) => b.data.date.localeCompare(a.data.date))
    .slice(0, limit);
}

/** "Easy run" or the workout name. */
export const sessionName = (session: Session) => (session.data.kind === "run" ? "Easy run" : session.data.name);

/** "30 min · 5 km" for a run, "12 sets done" for a workout. */
export function sessionDetail(session: Session) {
  if (session.data.kind === "run") return runText(session.data);
  const sets = session.data.exercises.reduce((n, e) => n + e.sets.filter((s) => s.done).length, 0);
  return `${sets} sets done`;
}

/**
 * Values for a chart drawn without axes, measured from just below the
 * lowest value so small changes stay visible. `pad` is the space kept
 * above and below.
 */
export function chartScale(values: number[], pad: number) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const base = low - pad;
  return { base, low, high, top: high - base + pad, shift: (value: number) => value - base };
}

export type Weigh = { id: string; date: string; kg: number };

/** Whole days from one date to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * The bodyweight chart: the latest weigh-in for each of the last 60 dates
 * and the average of up to 7 weigh-ins ending on each of them.
 */
export function bodyChart(daily: Weigh[]) {
  const points = daily.slice(-60);
  const trend = points.map((point, index) => {
    const window = points.slice(Math.max(0, index - 6), index + 1);
    return { date: point.date, kg: window.reduce((sum, item) => sum + item.kg, 0) / window.length };
  });
  const recent = daily.slice(-7);
  return {
    points,
    trend,
    lowest: points.length ? Math.min(...points.map((w) => w.kg)) : null,
    highest: points.length ? Math.max(...points.map((w) => w.kg)) : null,
    average: recent.length ? recent.reduce((n, w) => n + w.kg, 0) / recent.length : null,
  };
}

/** The weights the entry form accepts, in the person's units. */
export function weightLimits(units: Units) {
  return {
    min: Math.ceil(displayLoad(20, units) * 10) / 10,
    max: Math.floor(displayLoad(500, units) * 10) / 10,
  };
}

/** Checks a typed weigh-in. Returns the record to save or a message. */
export function parseWeighIn(
  date: string,
  text: string,
  units: Units,
): { error: string } | { data: Extract<RecordEntry["data"], { kind: "weight" }> } {
  const trimmed = text.trim().replace(",", ".");
  const value = Number(trimmed);
  const limits = weightLimits(units);
  if (!trimmed || !Number.isFinite(value)) return { error: "Enter a valid date and weight." };
  if (value < limits.min || value > limits.max)
    return { error: `Enter a weight from ${limits.min} to ${limits.max} ${units}.` };
  const result = weightSchema.safeParse({ kind: "weight", date, kg: toKg(value, units) });
  return result.success ? { data: result.data } : { error: "Enter a valid date and weight." };
}

/** The latest weigh-in saved for a date, which a new weigh-in replaces. */
export function weighInOn(records: RecordEntry[], date: string) {
  let found: Weigh | undefined;
  for (const record of records)
    if (record.data.kind === "weight" && record.data.date === date) found = { id: record.id, date, kg: record.data.kg };
  return found;
}

/** The record a new weigh-in for this date replaces, as the web app finds it. */
export function replacedWeighIn(records: RecordEntry[], date: string) {
  return records.find((r) => r.data.kind === "weight" && r.data.date === date)?.id;
}

type Weight = Extract<Entity, { kind: "weight" }>;

/** The version of a weigh-in's record shown on screen, which Edit and Remove act on. */
export function seenWeighIn(records: RecordEntry[], id: string): Opened<Weight> | undefined {
  const record = records.find((r) => r.id === id);
  return record?.data.kind === "weight" ? { id: record.id, revision: record.revision, data: record.data } : undefined;
}

type WeighInSync = {
  latest(id: string): { revision: number; data: Entity | null };
  put(data: Entity | null, id?: string, expectedRevision?: number): boolean;
};

/**
 * What became of a weigh-in removal: "changed" or "removed" when the record
 * moved on since the person saw it, so nothing was queued.
 */
type WeighInResult = "saved" | "changed" | "removed" | "failed";

/** Shown when an edit or removal was refused because the weigh-in moved on. */
export const weighInMovedOn = {
  saveChanged:
    "This weigh-in changed since you opened it, so your edit wasn't saved. Check the weigh-in for this date, then save again to replace it.",
  saveRemoved: "This weigh-in was removed since you opened it, so your edit wasn't saved. Save again to add it.",
  removeChanged: "This weigh-in changed since you opened it, so it wasn't removed. Check it and try again.",
  removeRemoved: "This weigh-in was already removed.",
  saveExists: (date: string) => `There's already a weigh-in for ${date}. Save again to replace it.`,
};

/**
 * What an edit saves over: the version of a date's weigh-in the person saw,
 * or `seen: null` when they saw none for that date.
 */
export type WeighInEdit = { date: string; seen: Opened<Weight> | null };

/** The weigh-in shown for `date` as an edit's target. */
export function weighInEdit(records: RecordEntry[], date: string): WeighInEdit {
  const shown = weighInOn(records, date);
  return { date, seen: (shown && seenWeighIn(records, shown.id)) ?? null };
}

/**
 * Saves a weigh-in. An edit saves only over the version of its date's
 * weigh-in the person saw: theirs at its revision and contents, or none.
 * When that weigh-in moved on, nothing is saved and `edit` is the version
 * now shown, which a second Save replaces only while it stays that version.
 * An edit moved to a date that has a weigh-in is refused as "exists" the
 * same way, so a second Save confirms replacing it. A new weigh-in
 * replaces the one saved for its date.
 */
export function saveWeighIn(
  sync: WeighInSync,
  records: RecordEntry[],
  data: Weight,
  editing?: WeighInEdit,
): { result: "saved" | "failed" } | { result: "changed" | "removed" | "exists"; edit: WeighInEdit } {
  if (!editing) return { result: sync.put(data, replacedWeighIn(records, data.date)) ? "saved" : "failed" };
  const edit = weighInEdit(records, data.date);
  if (editing.date !== data.date) {
    if (edit.seen) return { result: "exists", edit };
    return { result: sync.put(data) ? "saved" : "failed" };
  }
  const { seen } = editing;
  const current = seen ? editStatus(seen, sync.latest(seen.id)) : "current";
  if (current !== "current" || (!seen && edit.seen)) return { result: edit.seen ? "changed" : "removed", edit };
  if (!seen) return { result: sync.put(data) ? "saved" : "failed" };
  return { result: sync.put(data, seen.id, seen.revision) ? "saved" : "failed" };
}

/** Removes the weigh-in the person saw, only while it's still that version. */
export function removeWeighIn(sync: WeighInSync, seen: Opened<Weight> | undefined): WeighInResult {
  if (!seen) return "removed";
  const status = editStatus(seen, sync.latest(seen.id));
  if (status !== "current") return status;
  return sync.put(null, seen.id, seen.revision) ? "saved" : "failed";
}
