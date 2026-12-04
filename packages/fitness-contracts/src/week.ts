import { z } from "zod";
import {
  addDays,
  completedActivity,
  formatDate,
  formatShortDate,
  maximumExtraSessions,
  multipleSessionsContract,
  plannedSession,
  regularSessionId,
  reorganiseDays,
  sameData,
  scheduled,
  scheduledSessions,
  sessionResults,
  trainingRecords,
  unplannedWorkoutSessionId,
} from "./domain";
import { runCopy, runWeekday, weekdays } from "./running";
import type { StructuredRun } from "./running";
import { settingsSchema } from "./domain";
import type {
  DayActivity,
  Entity,
  ExtraSession,
  RecordEntry,
  Routine,
  ScheduledSession,
  Settings,
} from "./domain";

/*
 * Week rules the website and the iPhone app share: weekly plan progress and
 * reorganising a week by dragging sessions between days.
 */

type Plan = ReturnType<typeof scheduled>;

/**
 * How a new run on `date` links to the plan: the chosen added session, or
 * the date's regular run, while it has no result yet. Once the chosen
 * session has a result, the run is unplanned, so it can't complete another
 * session. Older records contracts can store neither the regular session's
 * link nor the unplanned mark.
 */
export function runSessionLink(
  settings: Settings,
  date: string,
  sessionId: string | undefined,
  records: RecordEntry[],
  storedContract: number,
): { planSessionId?: string; unplanned?: true } {
  const dated = sessionId === regularSessionId ? undefined : sessionId;
  const plan = dated
    ? plannedSession(settings, date, dated)
    : scheduled(settings, date);
  if (plan?.type !== "run") return {};
  const multiple = storedContract >= multipleSessionsContract;
  const done = sessionResults(
    scheduledSessions(settings, date),
    completedActivity(records).get(date),
  ).has(dated);
  if (done) return multiple ? { unplanned: true } : {};
  if (dated) return { planSessionId: dated };
  return multiple ? { planSessionId: regularSessionId } : {};
}

/** The seven days of the week starting on `monday`. */
export function weekDays(monday: string) {
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/** "Strength A", "Easy run" or "Rest" for a planned day. */
export function sessionName(plan: Plan) {
  return plan.type === "strength"
    ? (plan.routine?.name ?? "Strength")
    : plan.type === "run"
      ? (plan.run?.name ?? "Easy run")
      : "Rest";
}

export type DayState = "done" | "missed" | "planned" | "rest";

/** The planned session's status and any training recorded on the day. */
export function dayInfo(
  settings: Settings,
  activity: Map<string, DayActivity>,
  day: string,
  today: string,
  plans = scheduledSessions(settings, day),
) {
  const done = activity.get(day);
  const results = sessionResults(plans, done);
  const names = plans.map(sessionName);
  const sessions = plans.map((plan, index) => {
    const name = sessionName(plan);
    const duplicates = names.filter((item) => item === name).length;
    const position = names
      .slice(0, index + 1)
      .filter((item) => item === name).length;
    const resultId = results.get(plan.id);
    const state: DayState = resultId
      ? "done"
      : day < today
        ? "missed"
        : "planned";
    return {
      plan,
      name: duplicates > 1 ? `${name} (${position} of ${duplicates})` : name,
      state,
      status: sessionStatus[state],
      resultId,
    };
  });
  const plan: ScheduledSession = sessions[0]?.plan ?? scheduled(settings, day);
  const name =
    sessions.length > 1 ? `${sessions.length} sessions` : sessionName(plan);
  const completed =
    sessions.length > 0 && sessions.every(({ state }) => state === "done");
  const activeRest = sessions.length === 0 && (done?.strength || done?.run);
  const state: DayState =
    completed || activeRest
      ? "done"
      : sessions.length === 0
        ? "rest"
        : day < today
          ? "missed"
          : "planned";
  const status = activeRest ? "Activity recorded" : sessionStatus[state];
  // A rest day's results open History at the first of them.
  const resultId: string | undefined = activeRest
    ? done?.sessions?.[0]?.recordId
    : undefined;
  return { plan, name, state, status, done, sessions, resultId };
}

const sessionStatus = {
  done: "Done",
  rest: "Rest day",
  missed: "Not recorded",
  planned: "Planned",
};

/**
 * Card information for each session, including the rest card when the date
 * is empty. A workout in progress replaces its session's card, and a rest
 * day keeps its card while it names recorded activity.
 */
export function dayCards(
  info: ReturnType<typeof dayInfo>,
  day: string,
  active?: Entity,
) {
  if (active?.kind !== "workout" || active.date !== day)
    return info.sessions.length ? info.sessions : [info];
  if (!info.sessions.length) return info.state === "done" ? [info] : [];
  return info.sessions.filter(
    ({ plan }) =>
      plan.type !== "strength" ||
      (active.planSessionId ?? regularSessionId) !==
        (plan.id ?? regularSessionId),
  );
}

/** The completed workout for this routine and date, with corrections applied. */
export function recordedWorkout(
  records: RecordEntry[],
  date: string,
  routineId: string,
) {
  return trainingRecords(records).find(
    ({ data }) =>
      data.kind === "workout" &&
      Boolean(data.finishedAt) &&
      data.planSessionId !== unplannedWorkoutSessionId &&
      data.date === date &&
      data.routineId === routineId,
  );
}

export function workoutPlanResultId(
  settings: Settings,
  date: string,
  routineId: string,
  sessionId: string | undefined,
  records: RecordEntry[],
) {
  const sessions = scheduledSessions(settings, date);
  if (
    sessionId ||
    (sessions.length > 1 &&
      sessions.some(
        ({ id, type, routine }) =>
          !id && type === "strength" && routine?.id === routineId,
      ))
  ) {
    const id = sessionResults(
      sessions,
      completedActivity(records).get(date),
    ).get(sessionId === regularSessionId ? undefined : sessionId);
    return records.find(
      (record) =>
        record.id === id &&
        record.data.kind === "workout" &&
        record.data.routineId === routineId,
    )?.id;
  }
  return recordedWorkout(records, date, routineId)?.id;
}

/**
 * The routine a workout plan page shows and whether it is an introduction
 * session. A chosen session shows its own routine. Otherwise the page shows
 * the requested routine, as the date plans it when it plans that routine,
 * or the date's planned routine.
 */
export function planRoutine(
  settings: Settings,
  date: string,
  routineId?: string,
  sessionId?: string,
): { routine: Routine; intro: boolean } | undefined {
  if (!z.iso.date().safeParse(date).success) return undefined;
  const planned = sessionId
    ? plannedSession(settings, date, sessionId)
    : scheduled(settings, date);
  const routine = sessionId
    ? planned?.type === "strength" &&
      (!routineId || planned.routine?.id === routineId)
      ? planned.routine
      : undefined
    : routineId
      ? planned?.type === "strength" && planned.routine?.id === routineId
        ? planned.routine
        : settings.routines.find((item) => item.id === routineId)
      : planned?.type === "strength"
        ? planned.routine
        : undefined;
  return routine ? { routine, intro: planned?.intro ?? false } : undefined;
}

/**
 * The planned session a workout started from the plan page for `date` links
 * to, when it records `workoutDate`: the chosen session, or the date's
 * regular session when it plans this routine. A workout recorded for
 * another date, such as a future plan done today, or for a session that
 * already has a result is unplanned. Older records contracts can store
 * neither the regular session's link nor the unplanned mark.
 */
export function workoutSessionLink(
  settings: Settings,
  date: string,
  workoutDate: string,
  routineId: string,
  sessionId: string | undefined,
  records: RecordEntry[],
  storedContract: number,
) {
  const multiple = storedContract >= multipleSessionsContract;
  const recorded = workoutPlanResultId(
    settings,
    date,
    routineId,
    sessionId,
    records,
  );
  if (recorded || workoutDate !== date)
    return multiple ? unplannedWorkoutSessionId : undefined;
  if (sessionId) return sessionId;
  const regular = scheduled(settings, date);
  return multiple &&
    regular.type === "strength" &&
    regular.routine?.id === routineId
    ? regularSessionId
    : undefined;
}

function recordedLine(
  strength: boolean | undefined,
  run: boolean | undefined,
  day: string,
  today: string,
) {
  if (!strength && !run) return null;
  const kind = strength
    ? run
      ? "Strength and run"
      : "Strength workout"
    : "Run";
  return `${kind} recorded ${day === today ? "today" : `on ${formatDate(day)}`}.`;
}

/**
 * Results recorded on a date with planned sessions that no session matched,
 * such as an Apple Health run on a strength day or an extra unplanned
 * workout. A rest day has no sessions to match, so its card names them all.
 */
export function unmatchedResults(info: ReturnType<typeof dayInfo>) {
  if (!info.sessions.length) return [];
  const matched = new Set(info.sessions.map(({ resultId }) => resultId));
  return (info.done?.sessions ?? []).filter(
    ({ recordId }) => !matched.has(recordId),
  );
}

/**
 * The recorded activity on the day's card: everything on a rest day, or
 * the one session's result when nothing else was recorded. Other results
 * appear apart from the cards, through `unmatchedRecordedText`.
 */
export function recordedText(
  info: ReturnType<typeof dayInfo>,
  day: string,
  today: string,
) {
  if (info.sessions.length > 1 || unmatchedResults(info).length) return null;
  return recordedLine(info.done?.strength, info.done?.run, day, today);
}

/**
 * The line for results no session matched, shown on its own after the
 * day's session cards.
 */
export function unmatchedRecordedText(
  info: ReturnType<typeof dayInfo>,
  day: string,
  today: string,
) {
  const extra = unmatchedResults(info);
  return recordedLine(
    extra.some(({ type }) => type === "strength"),
    extra.some(({ type }) => type === "run"),
    day,
    today,
  );
}

/**
 * How far a weekly total is through its plan. The plan is met once every
 * planned session is done; a total with nothing planned or done has no progress.
 */
export function planProgress({
  done,
  planned,
  plannedDone = done,
}: {
  done: number;
  planned: number;
  plannedDone?: number;
}) {
  if (planned <= 0 && done <= 0) return null;
  return {
    met: plannedDone >= planned,
    fraction: planned > 0 ? Math.min(1, plannedDone / planned) : 1,
  };
}

// Reorganising a week

/**
 * The day a workout or run was recorded or started on, including the day a
 * workout correction moved a result to. The original record keeps the day
 * it moved from.
 */
function activityDate(data: Entity) {
  return data.kind === "workout" || data.kind === "run"
    ? data.date
    : data.kind === "workoutCorrection"
      ? data.replacement?.date
      : undefined;
}

/** The days with a recorded or started workout or run. */
export function activityDates(records: readonly RecordEntry[]) {
  return new Set(
    records.flatMap(({ data }) => {
      const date = activityDate(data);
      return date ? [date] : [];
    }),
  );
}

/** Past days and days with a recorded or started session stay fixed. */
export function lockedDay(day: string, today: string, records: RecordEntry[]) {
  return day < today || records.some(({ data }) => activityDate(data) === day);
}

/** The days in `days` that stay fixed. */
function lockedDays(days: string[], today: string, records: RecordEntry[]) {
  const active = activityDates(records);
  return days.map((day) => day < today || active.has(day));
}

/** The days in `days` that a move can change. */
export function movableDays(
  days: string[],
  today: string,
  records: RecordEntry[],
) {
  const locked = lockedDays(days, today, records);
  return days.filter((_, index) => !locked[index]);
}

/** A move needs two open days and a planned session among them. */
export function canReorganise(settings: Settings, movable: string[]) {
  return (
    movable.length >= 2 &&
    movable.some((day) => scheduledSessions(settings, day).length > 0)
  );
}

/**
 * Whether a day of the week without a recorded or started session has a
 * date-specific plan.
 */
export function canResetWeek(
  settings: Settings,
  days: string[],
  records: RecordEntry[] = [],
) {
  const active = activityDates(records);
  return days.some(
    (day) =>
      !active.has(day) &&
      (settings.dayPlans?.[day] || settings.extraSessions?.[day]?.length),
  );
}

/**
 * The settings with this week's date-specific plans removed. Days with a
 * recorded or started session keep every session, so their results keep
 * the plan they completed. Past days without one reset too, which keeps
 * older weeks within the dated-plan limit.
 */
export function resetWeek(
  settings: Settings,
  days: string[],
  records: RecordEntry[] = [],
): Settings {
  const active = activityDates(records);
  const open = new Set(days.filter((day) => !active.has(day)));
  const extraSessions = Object.fromEntries(
    Object.entries(settings.extraSessions ?? {}).filter(
      ([day]) => !open.has(day),
    ),
  );
  return {
    ...settings,
    extraSessions: Object.keys(extraSessions).length
      ? extraSessions
      : undefined,
    dayPlans: Object.fromEntries(
      Object.entries(settings.dayPlans ?? {}).filter(([day]) => !open.has(day)),
    ),
  };
}

/**
 * Whether two days hold the same session: the same type and, for strength,
 * the same routine snapshot. A dated plan keeps the routine as it was when
 * the day was moved, so a renamed or edited routine counts as different.
 */
function samePlan(a: Plan, b: Plan) {
  return (
    a.type === b.type &&
    (a.type !== "run" || sameData(a.run ?? null, b.run ?? null)) &&
    (a.type !== "strength" || sameData(a.routine ?? null, b.routine ?? null))
  );
}

function sameSessions(a: ScheduledSession[], b: ScheduledSession[]) {
  return (
    a.length === b.length &&
    a.every((plan, i) => {
      const next = b[i];
      return next && plan.id === next.id && samePlan(plan, next);
    })
  );
}

/** Changed added-session lists on dates with a saved override. */
function changedExtras(
  extras: Settings["extraSessions"],
  other: Settings["extraSessions"],
  dated: NonNullable<Settings["dayPlans"]>,
) {
  return Object.entries(extras ?? {}).filter(
    ([day, sessions]) => dated[day] && !sameData(sessions, other?.[day]),
  );
}

/**
 * Which days would gain or lose sessions in a reorganisation, or lose the
 * dated plan their session follows.
 */
export function movedWeekDays(before: Settings, after: Settings) {
  if (regularSessionChange(before, after)) return [];
  // Removing a dated plan changes that day's session, whatever else
  // changes with it, such as making a dated run repeat every week.
  const cleared = Object.keys(before.dayPlans ?? {}).filter(
    (day) =>
      !after.dayPlans?.[day] &&
      !samePlan(scheduled(before, day), scheduled(after, day)),
  );
  const {
    dayPlans: beforeDays,
    extraSessions: beforeExtras,
    ...beforeSettings
  } = before;
  const {
    dayPlans: afterDays,
    extraSessions: afterExtras,
    ...afterSettings
  } = after;
  if (!sameData(beforeSettings, afterSettings)) return cleared;
  const dated = afterDays ?? {};
  // A rearrangement sets the new dated plans.
  const changed = Object.entries(dated).flatMap(([day, plan]) =>
    !sameData(beforeDays?.[day], plan) &&
    !samePlan(scheduled(before, day), scheduled(after, day))
      ? [day]
      : [],
  );
  // A reorganisation moves each day's whole list and writes an override
  // on both days. Reset clears those overrides while keeping recorded
  // sessions. IDs can recur on different dates, so match full lists.
  const removed = changedExtras(beforeExtras, afterExtras, dated);
  const added = changedExtras(afterExtras, beforeExtras, dated);
  const changes = new Set([...cleared, ...changed]);
  const additionsById = new Map<string, typeof added>();
  for (const [day, sessions] of added) {
    const first = sessions[0];
    if (!first) continue;
    const matches = additionsById.get(first.id) ?? [];
    matches.push([day, sessions]);
    additionsById.set(first.id, matches);
  }
  for (const [source, sessions] of removed) {
    const first = sessions[0];
    if (!first) continue;
    for (const [target, next] of additionsById.get(first.id) ?? []) {
      if (source !== target && sameData(sessions, next)) {
        changes.add(source);
        changes.add(target);
      }
    }
  }
  return [...changes];
}

const dayActivityChanged =
  "A session was recorded or started on one of these days.";
export const weekActivityConflict = {
  reason: "week_activity",
  message: `${dayActivityChanged} Use the cloud version, then reopen the editor to see the updated plan.`,
};

/**
 * The fewest swaps that turn `start` into `goal`, as pairs of positions.
 * Each value names a session; a week has at most seven open days, so a
 * breadth-first search over the arrangements stays small.
 */
function fewestSwaps(
  start: number[],
  goal: number[],
): [number, number][] | undefined {
  const target = goal.join(",");
  const paths = new Map<string, [number, number][]>([[start.join(","), []]]);
  let frontier = [start];
  while (frontier.length > 0) {
    const next: number[][] = [];
    for (const state of frontier) {
      const path = paths.get(state.join(",")) ?? [];
      if (state.join(",") === target) return path;
      state.forEach((key, i) => {
        if (key === goal[i]) return;
        for (let j = i + 1; j < state.length; j += 1) {
          // Days already holding their session stay out of the swaps.
          if (state[j] === key || state[j] === goal[j]) continue;
          const swapped = [...state];
          [swapped[i], swapped[j]] = [state[j] ?? key, key];
          const id = swapped.join(",");
          if (paths.has(id)) continue;
          paths.set(id, [...path, [i, j]]);
          next.push(swapped);
        }
      });
    }
    frontier = next;
  }
  return undefined;
}

/**
 * One row of the reorganise list. `source` is the day whose planned session
 * sits on `day`; a new arrangement starts with every session on its own day.
 */
export type WeekSlot = {
  day: string;
  source: string;
  session: string;
  locked: boolean;
};

/** The week as the reorganise list shows it, with `order[i]` placed on the week's day `i`. */
export function weekSlots(
  settings: Settings,
  days: string[],
  order: string[],
  today: string,
  records: RecordEntry[],
): WeekSlot[] {
  const locked = lockedDays(days, today, records);
  return days.map((day, index) => {
    const source = order[index] ?? day;
    return {
      day,
      source,
      session:
        scheduledSessions(settings, source).map(sessionName).join(" + ") ||
        "Rest",
      locked: locked[index] ?? true,
    };
  });
}

/**
 * Applies a drag in the reorganise list. The moved sessions land among the
 * open days in the order shown, and fixed days keep their sessions. Indices
 * follow SwiftUI's `onMove`, which the website's list follows too:
 * `destination` counts rows before the moved ones are taken out.
 */
export function reorderWeek(
  order: string[],
  locked: boolean[],
  sources: number[],
  destination: number,
) {
  const moving = sources.filter(
    (index) => !locked[index] && index < order.length,
  );
  if (moving.length === 0) return order;
  const stays = (index: number) => !locked[index] && !moving.includes(index);
  const open = order.filter((_, index) => stays(index));
  const at = order
    .slice(0, Math.max(0, destination))
    .filter((_, index) => stays(index)).length;
  open.splice(at, 0, ...moving.map((index) => order[index] ?? ""));
  let next = 0;
  return order.map((source, index) =>
    locked[index] ? source : (open[next++] ?? source),
  );
}

/**
 * The days whose session changes, as "2 days change: Sat 28, Sun 29." The
 * list shows the new sessions, so this names only the days.
 */
export function reorderPreview(
  settings: Settings,
  days: string[],
  order: string[],
) {
  const changed = days.filter(
    (day, index) =>
      !sameSessions(
        scheduledSessions(settings, order[index] ?? day),
        scheduledSessions(settings, day),
      ),
  );
  if (changed.length === 0) return "";
  const names = changed.map((day) =>
    formatShortDate(day).split(" ").slice(0, 2).join(" "),
  );
  return `${changed.length === 1 ? "1 day changes" : `${changed.length} days change`}: ${names.join(", ")}.`;
}

/**
 * Turns the arrangement the list shows into settings with the fewest swaps
 * of the shared reorganise rule, so only days whose session changes gain a
 * dated plan. A change saved on another device since the sheet opened stops
 * the save, so it never overwrites that edit.
 */
export function planWeek(
  origin: { settings: Settings; revision: number },
  latest: { revision: number; data: Entity | null },
  days: string[],
  order: string[],
  today: string,
  records: RecordEntry[],
): { settings: Settings } | { error: string } {
  if (
    latest.revision !== origin.revision ||
    !sameData(latest.data, origin.settings)
  )
    return {
      error:
        "Your plan changed. Close this sheet and reopen it to use the saved plan.",
    };
  // The arrangement must hold exactly this week's days, so a draft never lands on another week.
  if (
    order.length !== days.length ||
    [...order].sort().join() !== [...days].sort().join()
  )
    return {
      error:
        "The week changed. Close this sheet and reopen it to arrange the week shown.",
    };
  const sessions: ScheduledSession[][] = [];
  const keyOf = (plan: ScheduledSession[]) => {
    const found = sessions.findIndex((session) => sameSessions(session, plan));
    if (found >= 0) return found;
    sessions.push(plan);
    return sessions.length - 1;
  };
  const current = days.map((day) =>
    keyOf(scheduledSessions(origin.settings, day)),
  );
  const wanted = days.map((day, index) =>
    keyOf(scheduledSessions(origin.settings, order[index] ?? day)),
  );
  const locked = lockedDays(days, today, records);
  const open = days.flatMap((_, index) => (locked[index] ? [] : [index]));
  const recorded = `${dayActivityChanged} Close this sheet and reopen it to see the current week.`;
  if (
    current.some((key, index) => !open.includes(index) && key !== wanted[index])
  )
    return { error: recorded };
  const swaps = fewestSwaps(
    open.map((index) => current[index] ?? -1),
    open.map((index) => wanted[index] ?? -1),
  );
  if (!swaps) return { error: recorded };
  try {
    let settings = origin.settings;
    for (const [a, b] of swaps) {
      const [first, second] = [
        days[open[a] ?? -1] ?? "",
        days[open[b] ?? -1] ?? "",
      ];
      // The shared rule moves a planned session, so a rest day is never the source.
      const [from, to] =
        scheduledSessions(settings, first).length === 0
          ? [second, first]
          : [first, second];
      settings = reorganiseDays(settings, from, to, today, records);
    }
    return { settings };
  } catch (problem) {
    return {
      error:
        problem instanceof Error ? problem.message : "Check the selected days.",
    };
  }
}

export const sessionCopy = {
  add: "Add session",
  edit: "Edit sessions",
  addRun: "Add easy run",
  addStrength: "Add a strength workout",
  addStructuredRun: "Add a structured run",
  remove: (name: string) => `Remove ${name}`,
  unavailable: "This planned session is no longer available.",
  limit: "This date has reached its session limit.",
  past: "Choose today or an upcoming day.",
  started: "This session has already been started or recorded.",
  failed: "The plan could not be saved. Check sync and try again.",
};

/** Recognises isolated changes to the date's regular slot. */
export function regularSessionChange(before: Settings, after: Settings) {
  const { dayPlans: previous, ...beforeSettings } = before;
  const { dayPlans: next, ...afterSettings } = after;
  if (!next) return undefined;
  const dates = new Set([...Object.keys(previous ?? {}), ...Object.keys(next)]);
  const changed = [...dates].filter(
    (date) => !sameData(previous?.[date], next[date]),
  );
  const date = changed[0];
  if (changed.length !== 1 || !date || !sameData(beforeSettings, afterSettings))
    return undefined;
  if (
    sameData(next[date], { type: "rest", routine: null }) &&
    scheduled(before, date).type !== "rest"
  )
    return { date, operation: "remove" as const };
  if (
    (before.extraSessions?.[date]?.length ?? 0) === maximumExtraSessions &&
    scheduled(before, date).type === "rest" &&
    next[date] &&
    next[date].type !== "rest"
  )
    return { date, operation: "add" as const };
  return undefined;
}

export function daySessionLimitReached(settings: Settings, date: string) {
  return (
    (settings.extraSessions?.[date]?.length ?? 0) >= maximumExtraSessions &&
    scheduled(settings, date).type !== "rest"
  );
}

export function removableDaySessions(
  settings: Settings,
  date: string,
  today: string,
  records: RecordEntry[],
) {
  if (date < today) return [];
  return dayInfo(
    settings,
    completedActivity(records),
    date,
    today,
  ).sessions.flatMap(({ plan, name }) => {
    const id = plan.id ?? regularSessionId;
    return extraSessionLocked(settings, date, records, id)
      ? []
      : [{ id, name, plan }];
  });
}

/** Removes one scheduled occurrence from its date. */
export function removeDaySession(
  settings: Settings,
  date: string,
  today: string,
  records: RecordEntry[],
  choice: { id: string; plan: ScheduledSession },
): ReturnType<typeof saveExtraSession> {
  const { id, plan } = choice;
  if (!sameData(plannedSession(settings, date, id), plan))
    return { error: sessionCopy.unavailable };
  if (id !== regularSessionId)
    return saveExtraSession(settings, date, today, records, { id, run: null });
  if (date < today) return { error: sessionCopy.past };
  if (extraSessionLocked(settings, date, records, id))
    return { error: sessionCopy.started };
  const parsed = settingsSchema.safeParse({
    ...settings,
    dayPlans: { ...settings.dayPlans, [date]: { type: "rest", routine: null } },
  });
  return parsed.success
    ? { settings: parsed.data }
    : { error: parsed.error.issues[0]?.message ?? sessionCopy.failed };
}

/** Add, edit or remove one dated session, leaving the repeating plan in place. */
export function saveExtraSession(
  settings: Settings,
  day: string,
  today: string,
  records: RecordEntry[],
  change: { add: ExtraSession } | { id: string; run: StructuredRun | null },
): { settings: Settings } | { error: string } {
  if (day < today) return { error: sessionCopy.past };
  const extraSessions = { ...settings.extraSessions };
  const sessions = extraSessions[day] ?? [];
  let dayPlans = settings.dayPlans;
  if ("add" in change) {
    if (daySessionLimitReached(settings, day))
      return { error: sessionCopy.limit };
    if (sessions.length === maximumExtraSessions) {
      // Reuse an empty regular slot when all separately stored slots are taken.
      const session = change.add;
      const plan =
        session.type === "strength"
          ? { type: session.type, routine: session.routine }
          : { type: session.type, routine: null, run: session.run };
      dayPlans = { ...dayPlans, [day]: plan };
      if (
        extraSessionLocked(
          { ...settings, dayPlans },
          day,
          records,
          regularSessionId,
        )
      )
        return { error: sessionCopy.started };
    } else {
      extraSessions[day] = [...sessions, change.add];
    }
  } else {
    const session = sessions.find(({ id }) => id === change.id);
    if (!session || (change.run && session.type !== "run"))
      return { error: sessionCopy.unavailable };
    if (extraSessionLocked(settings, day, records, change.id))
      return { error: sessionCopy.started };
    if (change.run) {
      const run = change.run;
      extraSessions[day] = sessions.map((item) =>
        item.id === change.id ? { id: item.id, type: "run", run } : item,
      );
    } else {
      const remaining = sessions.filter(({ id }) => id !== change.id);
      if (remaining.length) extraSessions[day] = remaining;
      else delete extraSessions[day];
    }
  }
  const parsed = settingsSchema.safeParse({
    ...settings,
    dayPlans,
    extraSessions: Object.keys(extraSessions).length
      ? extraSessions
      : undefined,
  });
  return parsed.success
    ? { settings: parsed.data }
    : { error: parsed.error.issues[0]?.message ?? sessionCopy.failed };
}

export function extraSessionLocked(
  settings: Settings,
  day: string,
  records: RecordEntry[],
  id: string,
) {
  const regular = id === regularSessionId;
  return (
    records.some(
      ({ data }) =>
        data.kind === "workout" &&
        data.date === day &&
        !data.finishedAt &&
        (data.planSessionId === id ||
          (regular &&
            !data.planSessionId &&
            scheduled(settings, day).type === "strength")),
    ) ||
    sessionResults(
      scheduledSessions(settings, day),
      completedActivity(records).get(day),
    ).has(regular ? undefined : id)
  );
}

/** Updates one calendar date or its weekday's repeating run. */
export function saveRunPlan(
  settings: Settings,
  day: string,
  today: string,
  records: RecordEntry[],
  repeat: boolean,
  run: StructuredRun | null,
): { settings: Settings } | { error: string } {
  if (lockedDay(day, today, records)) return { error: runCopy.blocked };
  if (scheduled(settings, day).type === "strength")
    return { error: runCopy.strength };
  const dayPlans = { ...settings.dayPlans };
  const weekday = runWeekday(day);
  if (!weekday) return { error: runCopy.blocked };
  const index = weekdays.indexOf(weekday);
  let next: Settings;
  if (repeat) {
    if (settings.schedule[index] === "strength")
      return { error: runCopy.weeklyStrength };
    const weeklyRuns = { ...settings.weeklyRuns };
    if (run) {
      weeklyRuns[weekday] = run;
      delete dayPlans[day];
    } else {
      delete weeklyRuns[weekday];
    }
    next = {
      ...settings,
      dayPlans,
      weeklyRuns: Object.keys(weeklyRuns).length ? weeklyRuns : undefined,
      schedule: run
        ? settings.schedule.map((type, i) => (i === index ? "run" : type))
        : settings.schedule,
    };
  } else {
    if (run) dayPlans[day] = { type: "run", routine: null, run };
    else delete dayPlans[day];
    next = { ...settings, dayPlans };
  }
  const result = settingsSchema.safeParse(next);
  return result.success
    ? { settings: result.data }
    : { error: result.error.issues[0]?.message ?? runCopy.failed };
}
