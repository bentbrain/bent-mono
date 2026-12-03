import { describe, expect, test } from "bun:test";
import {
  completedActivity,
  createWorkout,
  defaultSettings,
  maximumExtraSessions,
  nextSession,
  regularSessionId,
  reorganiseDays,
  scheduledSessions,
  sessionResults,
  settingsSchema,
  unplannedWorkoutSessionId,
} from "../src/domain";
import type {
  Entity,
  ExtraSession,
  RecordEntry,
  Settings,
} from "../src/domain";
import { requiredContract } from "../src/app";
import { weeklySummary } from "../src/progress";
import {
  canReorganise,
  canResetWeek,
  dayCards,
  dayInfo,
  daySessionLimitReached,
  lockedDay,
  movableDays,
  planProgress,
  planRoutine,
  planWeek,
  movedWeekDays,
  recordedText,
  unmatchedRecordedText,
  unmatchedResults,
  removableDaySessions,
  removeDaySession,
  reorderPreview,
  reorderWeek,
  resetWeek,
  runSessionLink,
  saveExtraSession,
  saveRunPlan,
  sessionCopy,
  weekDays,
  weekSlots,
  workoutPlanResultId,
  workoutSessionLink,
} from "../src/week";

// Synthetic plan: Monday 23 Nov 2026 starts a week of
// Strength A, run, Strength B, rest, Strength A, run, rest.
const monday = "2026-11-23";
const settings = defaultSettings(monday, "UTC");
const days = weekDays(monday);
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
  return {
    ...workout,
    startedAt: `${date}T08:00:00.000Z`,
    finishedAt: `${date}T09:00:00.000Z`,
    exercises: workout.exercises.map((exercise) => ({
      ...exercise,
      sets: exercise.sets.map((set) => ({ ...set, done: true })),
    })),
  };
}
const run = (
  date: string,
  minutes = 30,
  distanceKm = 5,
): Extract<Entity, { kind: "run" }> => ({
  kind: "run",
  date,
  minutes,
  distanceKm,
  notes: "",
});

describe("additional sessions on a date", () => {
  const strength: ExtraSession = {
    id: "00000000-0000-4000-8000-000000000071",
    type: "strength",
    routine: routineA,
  };
  const easy: ExtraSession = {
    id: "00000000-0000-4000-8000-000000000072",
    type: "run",
  };
  const secondRun: ExtraSession = {
    id: "00000000-0000-4000-8000-000000000073",
    type: "run",
  };
  const multiple: Settings = {
    ...settings,
    extraSessions: { [monday]: [strength, easy, secondRun] },
  };

  test("a new run links to its session only while that session has no result", () => {
    const tuesday = days[1]!;
    const dated = {
      ...settings,
      extraSessions: { [tuesday]: [easy, secondRun] },
    };
    expect(runSessionLink(dated, tuesday, easy.id, [], 7)).toEqual({
      planSessionId: easy.id,
    });
    expect(runSessionLink(dated, tuesday, undefined, [], 7)).toEqual({
      planSessionId: regularSessionId,
    });
    expect(runSessionLink(dated, tuesday, undefined, [], 6)).toEqual({});
    const recorded = [
      record({ ...run(tuesday), planSessionId: easy.id }),
      record({ ...run(tuesday), planSessionId: regularSessionId }),
    ];
    // A session with a result leaves the run unplanned, so it can't complete
    // another session.
    expect(runSessionLink(dated, tuesday, easy.id, recorded, 7)).toEqual({
      unplanned: true,
    });
    expect(
      runSessionLink(dated, tuesday, regularSessionId, recorded, 7),
    ).toEqual({ unplanned: true });
    expect(runSessionLink(dated, tuesday, easy.id, recorded, 6)).toEqual({});
    expect(runSessionLink(dated, tuesday, secondRun.id, recorded, 7)).toEqual({
      planSessionId: secondRun.id,
    });
    const onlyAdded = [record({ ...run(tuesday), planSessionId: easy.id })];
    const link = runSessionLink(dated, tuesday, easy.id, onlyAdded, 7);
    const activity = completedActivity([
      ...onlyAdded,
      record({ ...run(tuesday), ...link }),
    ]).get(tuesday);
    expect(
      sessionResults(scheduledSessions(dated, tuesday), activity).has(
        undefined,
      ),
    ).toBe(false);
    expect(runSessionLink(dated, monday, undefined, [], 7)).toEqual({});
  });

  test("day editing lets either unstarted session be removed from the date", () => {
    const initial = { ...settings, extraSessions: { [monday]: [easy] } };
    const choices = removableDaySessions(initial, monday, monday, []);
    expect(choices.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: regularSessionId, name: routineA.name },
      { id: easy.id, name: "Easy run" },
    ]);
    const regular = choices.find(({ id }) => id === regularSessionId);
    if (!regular) throw Error("Expected a strength session");
    const records = [record({ ...run(monday), planSessionId: easy.id })];
    expect(removableDaySessions(initial, monday, monday, records)).toEqual([
      regular,
    ]);
    const removed = removeDaySession(initial, monday, monday, records, regular);
    if ("error" in removed) throw Error(removed.error);
    expect(
      scheduledSessions(removed.settings, monday).map(({ id }) => id),
    ).toEqual([easy.id]);
    expect(scheduledSessions(removed.settings, "2026-11-30")).toEqual(
      scheduledSessions(initial, "2026-11-30"),
    );
    expect(movedWeekDays(initial, removed.settings)).toEqual([]);
    expect(
      removeDaySession(
        initial,
        monday,
        monday,
        [record(finishedWorkout(monday))],
        regular,
      ),
    ).toHaveProperty("error");
  });

  test("a removal applies only to the session displayed by the editor", () => {
    const choice = removableDaySessions(multiple, monday, monday, [])[0]!;
    const changed: Settings = {
      ...multiple,
      dayPlans: { [monday]: { type: "strength", routine: routineB } },
    };
    expect(removeDaySession(changed, monday, monday, [], choice)).toEqual({
      error: sessionCopy.unavailable,
    });
  });

  test("removing either kind of session frees room on the date", () => {
    const initial: Settings = {
      ...settings,
      extraSessions: {
        [monday]: Array.from({ length: maximumExtraSessions }, () => ({
          ...easy,
          id: crypto.randomUUID(),
        })),
      },
    };
    expect(daySessionLimitReached(initial, monday)).toBe(true);
    const choices = removableDaySessions(initial, monday, monday, []);
    for (const choice of [choices[0]!, choices[1]!]) {
      const removed = removeDaySession(initial, monday, monday, [], choice);
      if ("error" in removed) throw Error(removed.error);
      expect(daySessionLimitReached(removed.settings, monday)).toBe(false);
      const added = saveExtraSession(removed.settings, monday, monday, [], {
        add: { id: crypto.randomUUID(), type: "run" },
      });
      if ("error" in added) throw Error(added.error);
      expect(daySessionLimitReached(added.settings, monday)).toBe(true);
      expect(scheduledSessions(added.settings, monday)).toHaveLength(
        maximumExtraSessions + 1,
      );
      expect(movedWeekDays(removed.settings, added.settings)).toEqual([]);
    }
  });

  test("an active workout leaves other planned cards visible", () => {
    const settingsWithRun = {
      ...multiple,
      dayPlans: { [monday]: { type: "rest" as const, routine: null } },
      extraSessions: { [monday]: [easy] },
    };
    const info = dayInfo(settingsWithRun, new Map(), monday, monday);
    const active = createWorkout(settings, routineA, "2026-11-22", true, []);
    expect(dayCards(info, monday, active)).toEqual(info.sessions);
    expect(dayCards(info, monday, { ...active, date: monday })).toEqual(
      info.sessions,
    );
    // The active session's own card is the one that hides.
    const both: Settings = {
      ...settings,
      extraSessions: { [monday]: [strength] },
    };
    const day = dayInfo(both, new Map(), monday, monday);
    const regular = createWorkout(
      both,
      routineA,
      monday,
      true,
      [],
      regularSessionId,
    );
    expect(dayCards(day, monday, regular).map(({ plan }) => plan.id)).toEqual([
      strength.id,
    ]);
    const added = createWorkout(both, routineA, monday, true, [], strength.id);
    expect(dayCards(day, monday, added).map(({ plan }) => plan.id)).toEqual([
      undefined,
    ]);
  });

  test("a regular plan link stays separate from another session with the same routine", () => {
    const ownResult = record(finishedWorkout(monday));
    const otherResult = record({
      ...finishedWorkout(monday),
      planSessionId: strength.id,
    });
    expect(
      workoutPlanResultId(multiple, monday, routineA.id, regularSessionId, [
        ownResult,
        otherResult,
      ]),
    ).toBe(ownResult.id);

    const choice = removableDaySessions(multiple, monday, monday, [
      otherResult,
    ])[0]!;
    const removed = removeDaySession(
      multiple,
      monday,
      monday,
      [otherResult],
      choice,
    );
    if ("error" in removed) throw Error(removed.error);
    expect(
      workoutPlanResultId(
        removed.settings,
        monday,
        routineA.id,
        regularSessionId,
        [otherResult],
      ),
    ).toBeUndefined();
    expect(
      workoutPlanResultId(removed.settings, monday, routineA.id, strength.id, [
        otherResult,
      ]),
    ).toBe(otherResult.id);
  });

  test("repeating a completed workout leaves the rest of the plan and results intact", () => {
    const original = record({
      ...finishedWorkout(monday),
      planSessionId: strength.id,
    });
    const repeat = {
      ...createWorkout(
        multiple,
        routineA,
        monday,
        false,
        [],
        unplannedWorkoutSessionId,
      ),
      startedAt: `${monday}T11:00:00.000Z`,
    };
    const active = record(repeat);
    const before = dayInfo(
      multiple,
      completedActivity([original]),
      monday,
      monday,
    );
    expect(dayCards(before, monday, active.data)).toEqual(before.sessions);
    expect(
      removableDaySessions(multiple, monday, monday, [original, active]).map(
        ({ id }) => id,
      ),
    ).toContain(regularSessionId);

    const completedRepeatData = {
      ...finishedWorkout(monday),
      planSessionId: unplannedWorkoutSessionId,
    };
    const completedRepeat = record(completedRepeatData);
    const after = dayInfo(
      multiple,
      completedActivity([completedRepeat, original]),
      monday,
      monday,
    );
    expect(after.sessions.map(({ resultId }) => resultId)).toEqual([
      undefined,
      original.id,
      undefined,
      undefined,
    ]);
    const regularResult = record(finishedWorkout(monday));
    expect(
      workoutPlanResultId(multiple, monday, routineA.id, regularSessionId, [
        completedRepeat,
        regularResult,
      ]),
    ).toBe(regularResult.id);
    expect(
      workoutPlanResultId(settings, monday, routineA.id, undefined, [
        completedRepeat,
        regularResult,
      ]),
    ).toBe(regularResult.id);
    expect(
      workoutPlanResultId(settings, monday, routineA.id, undefined, [
        completedRepeat,
      ]),
    ).toBeUndefined();

    const correctedDate = "2026-11-30";
    const correction = record({
      kind: "workoutCorrection",
      workoutId: completedRepeat.id,
      replacement: { ...completedRepeatData, date: correctedDate },
      reason: "Corrected date",
    });
    const corrected = completedActivity([completedRepeat, correction]);
    expect(
      dayInfo(settings, corrected, correctedDate, correctedDate).sessions[0]
        ?.state,
    ).toBe("planned");
    expect(
      workoutPlanResultId(settings, correctedDate, routineA.id, undefined, [
        completedRepeat,
        correction,
      ]),
    ).toBeUndefined();
  });

  test("counts duplicate types, linking each result to just the selected session", () => {
    const records = [
      record(finishedWorkout(monday)),
      record({ ...run(monday), planSessionId: secondRun.id }),
    ];
    const info = dayInfo(multiple, completedActivity(records), monday, monday);
    expect(info.name).toBe("4 sessions");
    expect(info.state).toBe("planned");
    expect(info.sessions.map(({ state }) => state)).toEqual([
      "done",
      "planned",
      "planned",
      "done",
    ]);
    expect(nextSession(multiple, monday, records)?.plan.id).toBe(strength.id);
    expect(weeklySummary(multiple, records, monday, 1)[0]).toMatchObject({
      strength: { done: 1, planned: 4 },
      runs: { done: 1, planned: 4 },
    });
    expect(requiredContract(multiple)).toBe(7);
    expect(
      requiredContract({ ...run(monday), planSessionId: secondRun.id }),
    ).toBe(7);
    expect(requiredContract({ ...run(monday), unplanned: true })).toBe(7);
    expect(
      requiredContract({
        ...finishedWorkout(monday),
        planSessionId: strength.id,
      }),
    ).toBe(7);
  });

  test("keeps a completed regular strength slot even when its recorded routine differed", () => {
    const records = [record(finishedWorkout(monday, routineB))];
    const added: Settings = {
      ...settings,
      extraSessions: { [monday]: [easy] },
    };
    const day = dayInfo(added, completedActivity(records), monday, monday);
    expect(day.sessions.map(({ state }) => state)).toEqual(["done", "planned"]);
    expect(
      workoutPlanResultId(added, monday, routineA.id, undefined, records),
    ).toBeUndefined();
  });

  test("extra results do not complete other sessions or fill the weekly plan bar", () => {
    const records = [
      record({ ...run(monday), planSessionId: easy.id }),
      record({ ...run(monday), planSessionId: easy.id }),
      record(run(monday)),
    ];
    const summary = weeklySummary(multiple, records, monday, 1)[0];
    expect(summary?.runs).toEqual({ done: 3, planned: 4, plannedDone: 1 });
    expect(summary && planProgress(summary.runs)).toEqual({
      met: false,
      fraction: 0.25,
    });
  });

  test("unplanned workouts don't fill the weekly strength plan", () => {
    const records = [
      record({ ...finishedWorkout(monday), planSessionId: regularSessionId }),
      record({
        ...finishedWorkout(monday),
        planSessionId: unplannedWorkoutSessionId,
      }),
      record({
        ...finishedWorkout(monday),
        planSessionId: unplannedWorkoutSessionId,
      }),
    ];
    const summary = weeklySummary(settings, records, days[6]!, 1)[0];
    expect(summary?.strength).toEqual({ done: 3, planned: 3, plannedDone: 1 });
    expect(summary && planProgress(summary.strength)).toMatchObject({
      met: false,
    });
  });

  test("an unplanned workout leaves earlier strength progress unchanged", () => {
    // One workout on Monday's plan and one older unlinked workout on Thursday.
    const workouts = [
      record({ ...finishedWorkout(monday), planSessionId: regularSessionId }),
      record(finishedWorkout(days[3]!)),
    ];
    const before = weeklySummary(settings, workouts, days[6]!, 1)[0];
    const after = weeklySummary(
      settings,
      [
        ...workouts,
        record({
          ...finishedWorkout(days[3]!),
          planSessionId: unplannedWorkoutSessionId,
        }),
      ],
      days[6]!,
      1,
    )[0];
    expect(before?.strength).toEqual({ done: 2, planned: 3 });
    expect(after?.strength).toEqual({ done: 3, planned: 3, plannedDone: 2 });
  });

  test("a second run on a planned run day leaves strength progress unchanged", () => {
    // Monday's planned workout, an unlinked Thursday workout and Tuesday's run.
    const earlier = [
      record({ ...finishedWorkout(monday), planSessionId: regularSessionId }),
      record(finishedWorkout(days[3]!)),
      record({ ...run(days[1]!), planSessionId: regularSessionId }),
    ];
    const link = runSessionLink(settings, days[1]!, undefined, earlier, 7);
    expect(link).toEqual({ unplanned: true });
    const before = weeklySummary(settings, earlier, days[6]!, 1)[0];
    const after = weeklySummary(
      settings,
      [...earlier, record({ ...run(days[1]!), ...link })],
      days[6]!,
      1,
    )[0];
    expect(before?.strength).toEqual({ done: 2, planned: 3 });
    expect(after?.strength).toEqual(before?.strength);
    expect(after?.runs).toEqual({ done: 2, planned: 2, plannedDone: 1 });
  });

  test("a second run on a planned run day leaves run progress unchanged", () => {
    // Tuesday's planned run and an unlinked run on Thursday, a rest day.
    const earlier = [
      record({ ...run(days[1]!), planSessionId: regularSessionId }),
      record(run(days[3]!)),
    ];
    const link = runSessionLink(settings, days[1]!, undefined, earlier, 7);
    expect(link).toEqual({ unplanned: true });
    const before = weeklySummary(settings, earlier, days[6]!, 1)[0];
    const after = weeklySummary(
      settings,
      [...earlier, record({ ...run(days[1]!), ...link })],
      days[6]!,
      1,
    )[0];
    expect(before?.runs).toEqual({ done: 2, planned: 2 });
    expect(after?.runs).toEqual({ done: 3, planned: 2, plannedDone: 2 });
  });

  test("with an added strength session, runs on rest days leave the run plan open", () => {
    const withStrength = {
      ...settings,
      extraSessions: { [days[0]!]: [strength] },
    };
    // Runs on Thursday and Sunday, both rest days.
    const runs = [record(run(days[3]!)), record(run(days[6]!))];
    const summary = weeklySummary(withStrength, runs, days[6]!, 1)[0];
    expect(summary?.runs).toEqual({ done: 2, planned: 2, plannedDone: 0 });
  });

  test("an unplanned workout leaves the weekly run count unchanged", () => {
    // Runs on Thursday and Sunday, both rest days.
    const runs = [record(run(days[3]!)), record(run(days[6]!))];
    const before = weeklySummary(settings, runs, days[6]!, 1)[0];
    const after = weeklySummary(
      settings,
      [
        ...runs,
        record({
          ...finishedWorkout(monday),
          planSessionId: unplannedWorkoutSessionId,
        }),
      ],
      days[6]!,
      1,
    )[0];
    expect(before?.runs).toEqual({ done: 2, planned: 2 });
    expect(after?.runs).toEqual(before?.runs);
    expect(after?.strength).toEqual({ done: 1, planned: 3, plannedDone: 0 });
  });

  test("workout plans identify the specific completed result among copies of one routine", () => {
    const regular = record(finishedWorkout(monday));
    const extra = record({
      ...finishedWorkout(monday),
      planSessionId: strength.id,
    });
    expect(
      workoutPlanResultId(multiple, monday, routineA.id, strength.id, [
        regular,
      ]),
    ).toBeUndefined();
    expect(
      workoutPlanResultId(multiple, monday, routineA.id, strength.id, [
        regular,
        extra,
      ]),
    ).toBe(extra.id);
    expect(
      workoutPlanResultId(multiple, monday, routineA.id, undefined, [
        regular,
        extra,
      ]),
    ).toBe(regular.id);
  });

  test("adding a session keeps historical dates beyond the old count limit", () => {
    const extraSessions = Object.fromEntries(
      Array.from({ length: 180 }, (_, index) => [
        new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
        [{ ...easy, id: crypto.randomUUID() }],
      ]),
    );
    const result = saveExtraSession(
      { ...settings, extraSessions },
      monday,
      monday,
      [],
      { add: strength },
    );
    if ("error" in result) throw Error(result.error);
    expect(Object.keys(result.settings.extraSessions ?? {})).toHaveLength(181);
    expect(
      scheduledSessions(result.settings, monday).map(({ id }) => id),
    ).toContain(strength.id);
  });

  test("rejects a large UTF-8 plan before its mutation can exceed the request limit", () => {
    const manySteps = Array.from({ length: 40 }, () => ({
      name: "走".repeat(80),
      metric: "time",
      target: 600,
    }));
    const extraSessions = Object.fromEntries(
      Array.from({ length: 130 }, (_, index) => [
        new Date(Date.UTC(2026, 10, index + 23)).toISOString().slice(0, 10),
        Array.from({ length: 7 }, () => ({
          id: crypto.randomUUID(),
          type: "run",
          run: { name: "Intervals", steps: manySteps },
        })),
      ]),
    );
    expect(
      settingsSchema.safeParse({ ...settings, extraSessions }).error?.issues,
    ).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("too large to sync"),
      }),
    );
  });

  test("can add after another session, and removes only an unstarted extra session", () => {
    const records = [record(finishedWorkout(monday))];
    const added = saveExtraSession(settings, monday, monday, records, {
      add: strength,
    });
    if ("error" in added) throw Error(added.error);
    const started = record(
      createWorkout(settings, routineA, monday, false, records, strength.id),
    );
    expect(
      saveExtraSession(added.settings, monday, monday, [...records, started], {
        id: strength.id,
        run: null,
      }),
    ).toHaveProperty("error");
    const removed = saveExtraSession(added.settings, monday, monday, records, {
      id: strength.id,
      run: null,
    });
    if ("error" in removed) throw Error(removed.error);
    expect(scheduledSessions(removed.settings, monday)).toEqual(
      scheduledSessions(settings, monday),
    );
    expect(requiredContract(removed.settings)).toBe(requiredContract(settings));
  });

  test("reorganises a whole day and resets it to the repeating week", () => {
    const thursday = "2026-11-26";
    const order = days.map((date) =>
      date === monday ? thursday : date === thursday ? monday : date,
    );
    const moved = planWeek(
      { settings: multiple, revision: 1 },
      { data: multiple, revision: 1 },
      days,
      order,
      monday,
      [],
    );
    if ("error" in moved) throw Error(moved.error);
    expect(
      scheduledSessions(moved.settings, thursday).map(({ id }) => id),
    ).toEqual([undefined, strength.id, easy.id, secondRun.id]);
    expect(scheduledSessions(moved.settings, monday)).toEqual([]);
    expect(scheduledSessions(resetWeek(moved.settings, days), monday)).toEqual(
      scheduledSessions(settings, monday),
    );
  });
});

describe("daily plan status", () => {
  test("dayInfo follows the plan and the records", () => {
    const today = "2026-11-25";
    const records = [
      record(finishedWorkout("2026-11-23")),
      record(run("2026-11-26")),
    ];
    const activity = completedActivity(records);
    const done = dayInfo(settings, activity, "2026-11-23", today);
    expect(done).toMatchObject({
      name: "Strength A",
      status: "Done",
      state: "done",
    });
    const missed = dayInfo(settings, activity, "2026-11-24", today);
    expect(missed).toMatchObject({
      name: "Easy run",
      status: "Not recorded",
      state: "missed",
    });
    const planned = dayInfo(settings, activity, "2026-11-25", today);
    expect(planned).toMatchObject({
      name: "Strength B",
      status: "Planned",
      state: "planned",
    });
    // A run on a rest day counts as other activity.
    const other = dayInfo(settings, activity, "2026-11-26", today);
    expect(other).toMatchObject({
      name: "Rest",
      status: "Activity recorded",
      state: "done",
    });
    const rest = dayInfo(settings, activity, "2026-11-29", today);
    expect(rest).toMatchObject({ status: "Rest day", state: "rest" });
  });

  test("a one-session day names results the session did not match apart from its card", () => {
    const records = [
      record(finishedWorkout("2026-11-23")),
      record(run("2026-11-23")),
    ];
    const info = dayInfo(
      settings,
      completedActivity(records),
      "2026-11-23",
      "2026-11-24",
    );
    expect(recordedText(info, "2026-11-23", "2026-11-24")).toBeNull();
    expect(unmatchedRecordedText(info, "2026-11-23", "2026-11-24")).toBe(
      "Run recorded on Mon 23 Nov 2026.",
    );
    const runOnly = dayInfo(
      settings,
      completedActivity([record(run("2026-11-24"))]),
      "2026-11-24",
      "2026-11-24",
    );
    expect(recordedText(runOnly, "2026-11-24", "2026-11-24")).toBe(
      "Run recorded today.",
    );
  });

  test("unmatchedRecordedText names results no session matched on a two-session date", () => {
    const extra: ExtraSession = {
      id: "00000000-0000-4000-8000-000000000081",
      type: "strength",
      routine: routineB,
    };
    const twoSessions: Settings = {
      ...settings,
      extraSessions: { [monday]: [extra] },
    };
    const healthRun = record({ ...run(monday), notes: "Apple Health" });
    const info = dayInfo(
      twoSessions,
      completedActivity([healthRun]),
      monday,
      monday,
    );
    expect(info.sessions.map(({ state }) => state)).toEqual([
      "planned",
      "planned",
    ]);
    expect(recordedText(info, monday, monday)).toBeNull();
    expect(unmatchedRecordedText(info, monday, monday)).toBe(
      "Run recorded today.",
    );
    expect(unmatchedResults(info).map(({ recordId }) => recordId)).toEqual([
      healthRun.id,
    ]);

    const workout = record({
      ...finishedWorkout(monday, routineB),
      planSessionId: extra.id,
    });
    const linked = dayInfo(
      twoSessions,
      completedActivity([workout]),
      monday,
      monday,
    );
    expect(linked.sessions.map(({ state }) => state)).toEqual([
      "planned",
      "done",
    ]);
    expect(recordedText(linked, monday, monday)).toBeNull();
    expect(unmatchedRecordedText(linked, monday, monday)).toBeNull();
    expect(unmatchedResults(linked)).toEqual([]);

    const unplannedWorkout = record({
      ...finishedWorkout(monday, routineB),
      planSessionId: unplannedWorkoutSessionId,
    });
    const both = dayInfo(
      twoSessions,
      completedActivity([healthRun, unplannedWorkout]),
      monday,
      monday,
    );
    expect(unmatchedRecordedText(both, monday, monday)).toBe(
      "Strength and run recorded today.",
    );
    expect(unmatchedResults(both)).toHaveLength(2);
  });

  test("unmatchedRecordedText names an unplanned run on a one-session date", () => {
    const unplanned = record({ ...run(monday), unplanned: true });
    const info = dayInfo(
      settings,
      completedActivity([unplanned]),
      monday,
      "2026-11-24",
    );
    expect(info).toMatchObject({ name: "Strength A", state: "missed" });
    expect(recordedText(info, monday, "2026-11-24")).toBeNull();
    expect(unmatchedRecordedText(info, monday, "2026-11-24")).toBe(
      "Run recorded on Mon 23 Nov 2026.",
    );
    expect(unmatchedResults(info).map(({ recordId }) => recordId)).toEqual([
      unplanned.id,
    ]);
  });

  test("a rest day names everything recorded on its card", () => {
    const sunday = "2026-11-29";
    const info = dayInfo(
      settings,
      completedActivity([
        record(finishedWorkout(sunday)),
        record({ ...run(sunday), unplanned: true }),
      ]),
      sunday,
      sunday,
    );
    expect(info.sessions).toEqual([]);
    expect(recordedText(info, sunday, sunday)).toBe(
      "Strength and run recorded today.",
    );
    expect(unmatchedResults(info)).toEqual([]);
    expect(unmatchedRecordedText(info, sunday, sunday)).toBeNull();
    // View results opens History at the day's first result.
    expect(info.resultId).toBe(info.done?.sessions?.[0]?.recordId);
    expect(info.resultId).toBeDefined();
    // A workout started on the rest day keeps the card that names the activity.
    const draft = createWorkout(settings, routineA, sunday, true, []);
    expect(dayCards(info, sunday, draft)).toEqual([info]);
    const empty = dayInfo(settings, new Map(), sunday, sunday);
    expect(empty.resultId).toBeUndefined();
    expect(dayCards(empty, sunday, draft)).toEqual([]);
  });

  test("an Apple Health run leaves Strength B planned until the workout is finished", () => {
    const today = "2026-11-25";
    const syncedRun = record({ ...run(today), notes: "Apple Health" });
    const activity = completedActivity([syncedRun]);
    const planned = dayInfo(settings, activity, today, today);
    expect(planned).toMatchObject({
      name: "Strength B",
      state: "planned",
      status: "Planned",
    });
    expect(recordedText(planned, today, today)).toBeNull();
    expect(unmatchedRecordedText(planned, today, today)).toBe(
      "Run recorded today.",
    );
    expect(dayInfo(settings, activity, today, "2026-11-26")).toMatchObject({
      state: "missed",
      status: "Not recorded",
    });
    const started = record(createWorkout(settings, routineB, today, true, []));
    expect(
      dayInfo(settings, completedActivity([syncedRun, started]), today, today)
        .state,
    ).toBe("planned");
    const finished = record(finishedWorkout(today, routineB));
    const done = dayInfo(
      settings,
      completedActivity([syncedRun, finished]),
      today,
      today,
    );
    expect(done).toMatchObject({ state: "done", status: "Done" });
    expect(recordedText(done, today, today)).toBeNull();
    expect(unmatchedRecordedText(done, today, today)).toBe(
      "Run recorded today.",
    );
    expect(unmatchedResults(done).map(({ recordId }) => recordId)).toEqual([
      syncedRun.id,
    ]);
  });

  test("a strength workout leaves a scheduled run planned", () => {
    const today = "2026-11-24";
    const workout = record(finishedWorkout(today));
    const info = dayInfo(settings, completedActivity([workout]), today, today);
    expect(info).toMatchObject({
      name: "Easy run",
      state: "planned",
      status: "Planned",
    });
    expect(recordedText(info, today, today)).toBeNull();
    expect(unmatchedRecordedText(info, today, today)).toBe(
      "Strength workout recorded today.",
    );
    expect(
      dayInfo(
        settings,
        completedActivity([workout, record(run(today))]),
        today,
        today,
      ).state,
    ).toBe("done");
  });
});

describe("weekly plan progress", () => {
  test("weekDays lists Monday to Sunday", () => {
    expect(days).toEqual([
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
    ]);
  });

  test("planProgress fills towards the plan and is met once every planned session is done", () => {
    expect(planProgress({ done: 1, planned: 4 })).toEqual({
      met: false,
      fraction: 0.25,
    });
    expect(planProgress({ done: 3, planned: 3 })).toEqual({
      met: true,
      fraction: 1,
    });
    expect(planProgress({ done: 3, planned: 2 })).toEqual({
      met: true,
      fraction: 1,
    });
    expect(planProgress({ done: 1, planned: 0 })).toEqual({
      met: true,
      fraction: 1,
    });
    expect(planProgress({ done: 0, planned: 0 })).toBeNull();
  });
});

describe("reorganising a week", () => {
  const today = "2026-11-24";

  test("past days and days with sessions are fixed", () => {
    const records = [
      record(createWorkout(settings, routineB, "2026-11-25", true, [])),
    ];
    expect(lockedDay("2026-11-23", today, records)).toBe(true);
    expect(lockedDay("2026-11-25", today, records)).toBe(true);
    expect(lockedDay("2026-11-26", today, records)).toBe(false);
    expect(movableDays(days, today, records)).toEqual([
      "2026-11-24",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
    ]);
  });

  test("a move needs two open days and a planned session", () => {
    expect(canReorganise(settings, movableDays(days, today, []))).toBe(true);
    expect(canReorganise(settings, ["2026-11-29"])).toBe(false);
    expect(canReorganise(settings, ["2026-11-26", "2026-11-29"])).toBe(false);
  });

  test("the list shows every day with fixed days locked", () => {
    const records = [
      record(createWorkout(settings, routineB, "2026-11-25", true, [])),
    ];
    expect(
      weekSlots(settings, days, days, today, records).map(
        ({ session, locked }) => [session, locked],
      ),
    ).toEqual([
      ["Strength A", true],
      ["Easy run", false],
      ["Strength B", true],
      ["Rest", false],
      ["Strength A", false],
      ["Easy run", false],
      ["Rest", false],
    ]);
  });

  test("a drag moves the session and shifts the open days between", () => {
    const locked = days.map((day) => lockedDay(day, today, []));
    // Tuesday's run dragged below Thursday's rest: Wednesday and Thursday shift up.
    expect(reorderWeek(days, locked, [1], 4)).toEqual([
      "2026-11-23",
      "2026-11-25",
      "2026-11-26",
      "2026-11-24",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
    ]);
    // Sunday dragged to the top lands on the first open day, after the fixed Monday.
    expect(reorderWeek(days, locked, [6], 0)).toEqual([
      "2026-11-23",
      "2026-11-29",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
    ]);
  });

  test("fixed days never move", () => {
    const locked = days.map((day) => lockedDay(day, "2026-11-28", []));
    expect(reorderWeek(days, locked, [2], 6)).toBe(days);
    // A drop above the fixed days lands on the first open one.
    expect(reorderWeek(days, locked, [6], 1)).toEqual([
      ...days.slice(0, 5),
      "2026-11-29",
      "2026-11-28",
    ]);
    expect(reorderWeek(days, locked, [5], 7)).toEqual([
      ...days.slice(0, 5),
      "2026-11-29",
      "2026-11-28",
    ]);
  });

  test("the preview names each day whose session changes", () => {
    expect(reorderPreview(settings, days, days)).toBe("");
    const order = [...days.slice(0, 5), "2026-11-29", "2026-11-28"];
    expect(reorderPreview(settings, days, order)).toBe(
      "2 days change: Sat 28, Sun 29.",
    );
    // Swapping two rest days changes nothing.
    expect(
      reorderPreview(settings, days, [
        days[0]!,
        days[1]!,
        days[2]!,
        "2026-11-29",
        days[4]!,
        days[5]!,
        "2026-11-26",
      ]),
    ).toBe("");
  });

  test("planWeek saves the arrangement with the shared rule", () => {
    const origin = { settings, revision: 3 };
    const locked = days.map((day) => lockedDay(day, today, []));
    const order = reorderWeek(days, locked, [1], 4);
    const result = planWeek(
      origin,
      { revision: 3, data: settings },
      days,
      order,
      today,
      [],
    );
    if (!("settings" in result)) throw new Error(result.error);
    expect(
      weekSlots(result.settings, days, days, today, []).map(
        ({ session }) => session,
      ),
    ).toEqual([
      "Strength A",
      "Strength B",
      "Rest",
      "Easy run",
      "Strength A",
      "Easy run",
      "Rest",
    ]);
    expect(result.settings.dayPlans?.["2026-11-25"]).toEqual({
      type: "rest",
      routine: null,
    });
    expect(Object.keys(result.settings.dayPlans ?? {}).sort()).toEqual([
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
    ]);
  });

  test("planWeek keeps routines and leaves matching days alone", () => {
    const origin = { settings, revision: 1 };
    // Friday's Strength A to Tuesday: Tuesday to Friday shift by a day.
    const locked = days.map((day) => lockedDay(day, today, []));
    const order = reorderWeek(days, locked, [4], 1);
    const result = planWeek(
      origin,
      { revision: 1, data: settings },
      days,
      order,
      today,
      [],
    );
    if (!("settings" in result)) throw new Error(result.error);
    expect(result.settings.dayPlans?.["2026-11-24"]).toEqual({
      type: "strength",
      routine: routineA,
    });
    expect(result.settings.dayPlans?.["2026-11-25"]).toEqual({
      type: "run",
      routine: null,
    });
    expect(result.settings.dayPlans?.["2026-11-26"]).toEqual({
      type: "strength",
      routine: routineB,
    });
    expect(result.settings.dayPlans?.["2026-11-27"]).toEqual({
      type: "rest",
      routine: null,
    });
    expect(result.settings.dayPlans?.["2026-11-23"]).toBeUndefined();
  });

  test("planWeek works around fixed days with matching sessions", () => {
    // Wednesday's Strength B is recorded; Friday's Strength A moves to Thursday.
    const records = [record(finishedWorkout("2026-11-25", routineB))];
    const locked = days.map((day) => lockedDay(day, today, records));
    const order = reorderWeek(days, locked, [4], 3);
    const result = planWeek(
      { settings, revision: 1 },
      { revision: 1, data: settings },
      days,
      order,
      today,
      records,
    );
    if (!("settings" in result)) throw new Error(result.error);
    expect(result.settings.dayPlans?.["2026-11-26"]).toEqual({
      type: "strength",
      routine: routineA,
    });
    expect(result.settings.dayPlans?.["2026-11-27"]).toEqual({
      type: "rest",
      routine: null,
    });
    expect(result.settings.dayPlans?.["2026-11-25"]).toBeUndefined();
  });

  test("planWeek writes dated plans only for days whose session changes", () => {
    // Friday's Strength A dragged below a weekend of two runs.
    const weekend: Settings = {
      ...settings,
      dayPlans: { "2026-11-29": { type: "run", routine: null } },
    };
    const friday = "2026-11-27";
    const locked = days.map((day) => lockedDay(day, friday, []));
    const order = reorderWeek(days, locked, [4], 7);
    const result = planWeek(
      { settings: weekend, revision: 1 },
      { revision: 1, data: weekend },
      days,
      order,
      friday,
      [],
    );
    if (!("settings" in result)) throw new Error(result.error);
    expect(result.settings.dayPlans).toEqual({
      "2026-11-27": { type: "run", routine: null },
      "2026-11-29": { type: "strength", routine: routineA },
    });
  });

  test("an edited routine counts as a different session", () => {
    // Tuesday keeps a dated copy of Strength A from before it was renamed.
    const older = { ...routineA, name: "Strength A (old)" };
    const moved: Settings = {
      ...settings,
      dayPlans: { "2026-11-24": { type: "strength", routine: older } },
    };
    const order = [
      "2026-11-23",
      "2026-11-27",
      "2026-11-25",
      "2026-11-26",
      "2026-11-24",
      "2026-11-28",
      "2026-11-29",
    ];
    expect(reorderPreview(moved, days, order)).toBe(
      "2 days change: Tue 24, Fri 27.",
    );
    const result = planWeek(
      { settings: moved, revision: 1 },
      { revision: 1, data: moved },
      days,
      order,
      today,
      [],
    );
    if (!("settings" in result)) throw new Error(result.error);
    expect(result.settings.dayPlans?.["2026-11-24"]).toEqual({
      type: "strength",
      routine: routineA,
    });
    expect(result.settings.dayPlans?.["2026-11-27"]).toEqual({
      type: "strength",
      routine: older,
    });
  });

  test("planWeek stops when the plan changed on another device", () => {
    const origin = { settings, revision: 3 };
    const changed: Settings = { ...settings, goal: "Run further" };
    const order = [...days.slice(0, 5), "2026-11-29", "2026-11-28"];
    expect(
      planWeek(origin, { revision: 4, data: changed }, days, order, today, []),
    ).toEqual({
      error:
        "Your plan changed. Close this sheet and reopen it to use the saved plan.",
    });
    expect(
      planWeek(origin, { revision: 3, data: changed }, days, order, today, []),
    ).toHaveProperty("error");
  });

  test("planWeek only saves an arrangement of the week it was given", () => {
    const origin = { settings, revision: 1 };
    const latest = { revision: 1, data: settings };
    const error = {
      error:
        "The week changed. Close this sheet and reopen it to arrange the week shown.",
    };
    // A draft from another week, or with a day missing or repeated, is refused.
    expect(
      planWeek(origin, latest, weekDays("2026-11-30"), days, today, []),
    ).toEqual(error);
    expect(planWeek(origin, latest, days, days.slice(1), today, [])).toEqual(
      error,
    );
    expect(
      planWeek(origin, latest, days, [days[1]!, ...days.slice(1)], today, []),
    ).toEqual(error);
  });

  test("planWeek stops when a session was recorded on a changed day", () => {
    // A session recorded after the sheet opened fixes its day.
    const order = [...days.slice(0, 5), "2026-11-29", "2026-11-28"];
    const records = [record(run("2026-11-29"))];
    expect(
      planWeek(
        { settings, revision: 1 },
        { revision: 1, data: settings },
        days,
        order,
        today,
        records,
      ),
    ).toEqual({
      error:
        "A session was recorded or started on one of these days. Close this sheet and reopen it to see the current week.",
    });
  });

  test("reset removes only this week's dated plans", () => {
    const moved = {
      ...settings,
      dayPlans: {
        "2026-11-27": { type: "rest" as const, routine: null },
        "2026-12-04": { type: "rest" as const, routine: null },
      },
    };
    expect(canResetWeek(settings, days)).toBe(false);
    expect(canResetWeek(moved, days)).toBe(true);
    expect(resetWeek(moved, days).dayPlans).toEqual({
      "2026-12-04": { type: "rest", routine: null },
    });
  });

  test("reset keeps every session on days with activity", () => {
    // Monday's and Friday's sessions are removed, Wednesday's run moves in
    // and Wednesday and Friday each gain a run.
    const added = { id: crypto.randomUUID(), type: "run" as const };
    const other = { id: crypto.randomUUID(), type: "run" as const };
    const planned: Settings = {
      ...settings,
      dayPlans: {
        "2026-11-23": { type: "rest", routine: null },
        "2026-11-25": { type: "run", routine: null },
        "2026-11-27": { type: "rest", routine: null },
      },
      extraSessions: { "2026-11-25": [added], "2026-11-27": [other] },
    };
    // Wednesday has a started workout for nothing in particular.
    const records = [
      record(createWorkout(settings, routineA, "2026-11-25", true, [])),
    ];
    // Monday is past and has no session, so it resets too, which keeps
    // older weeks within the dated-plan limit.
    const reset = resetWeek(planned, days, records);
    expect(reset.dayPlans).toEqual({
      "2026-11-25": { type: "run", routine: null },
    });
    expect(reset.extraSessions).toEqual({ "2026-11-25": [added] });
    expect(canResetWeek(reset, days, records)).toBe(false);
    expect(movedWeekDays(planned, reset).sort()).toEqual([
      "2026-11-23",
      "2026-11-27",
    ]);
  });

  test("a corrected workout fixes the day it moved to", () => {
    const thursday = "2026-11-26";
    const data = finishedWorkout("2026-11-25");
    const original = record(data);
    const correction = record({
      kind: "workoutCorrection",
      workoutId: original.id,
      replacement: { ...data, date: thursday },
      reason: "Wrong day",
    });
    const dated: Settings = {
      ...settings,
      dayPlans: { [thursday]: { type: "strength", routine: routineA } },
    };
    const records = [original, correction];
    expect(lockedDay(thursday, "2026-11-23", records)).toBe(true);
    expect(resetWeek(dated, days, records).dayPlans).toEqual(dated.dayPlans);
    expect(canResetWeek(dated, days, records)).toBe(false);
  });

  test("reset keeps a completed session in a full date's regular slot", () => {
    const thursday = "2026-11-26";
    const extras = Array.from({ length: maximumExtraSessions }, () => ({
      id: crypto.randomUUID(),
      type: "run" as const,
    }));
    const full: Settings = {
      ...settings,
      extraSessions: { [thursday]: extras },
    };
    const added = saveExtraSession(full, thursday, thursday, [], {
      add: { id: crypto.randomUUID(), type: "strength", routine: routineA },
    });
    if ("error" in added) throw Error(added.error);
    const workout = {
      ...createWorkout(
        added.settings,
        routineA,
        thursday,
        true,
        [],
        regularSessionId,
      ),
      finishedAt: `${thursday}T09:00:00.000Z`,
    };
    const records = [record(workout)];
    const reset = resetWeek(added.settings, days, records);
    expect(reset.dayPlans?.[thursday]).toEqual(
      added.settings.dayPlans?.[thursday],
    );
    expect(reset.extraSessions?.[thursday]).toEqual(extras);
    const info = dayInfo(reset, completedActivity(records), thursday, thursday);
    expect(
      info.sessions.find(({ plan }) => plan.id === undefined)?.resultId,
    ).toBe(records[0]!.id);
  });

  test("reset leaves a moved session that was done where it is", () => {
    const tuesday = "2026-11-24";
    // Monday's Strength A moved to Tuesday and done there, seen on Saturday.
    const moved = reorganiseDays(settings, monday, tuesday, monday, []);
    const records = [
      record({ ...finishedWorkout(tuesday), planSessionId: regularSessionId }),
    ];
    const saturday = "2026-11-28";
    const reset = resetWeek(moved, days, records);
    expect(Object.keys(reset.dayPlans ?? {})).toEqual([tuesday]);
    expect(reset.dayPlans?.[tuesday]).toEqual(moved.dayPlans?.[tuesday]);
    expect(movedWeekDays(moved, reset)).toEqual([monday]);
    expect(
      dayInfo(reset, completedActivity(records), tuesday, saturday).state,
    ).toBe("done");
    expect(canResetWeek(reset, days, records)).toBe(false);
  });

  test("removing a dated plan counts as a change to its day", () => {
    const thursday = "2026-11-26";
    const dated: Settings = {
      ...settings,
      dayPlans: { [thursday]: { type: "run", routine: null } },
    };
    const cleared = { ...dated, dayPlans: {} };
    expect(movedWeekDays(dated, cleared)).toEqual([thursday]);
    expect(movedWeekDays(dated, { ...dated, dayPlans: undefined })).toEqual([
      thursday,
    ]);
    // Making a dated run repeat every week removes the date's plan too.
    const weekly = saveRunPlan(dated, thursday, thursday, [], true, {
      name: "Tempo",
      steps: [{ name: "Steady", metric: "time", target: 1200 }],
    });
    if ("error" in weekly) throw Error(weekly.error);
    expect(weekly.settings.dayPlans?.[thursday]).toBeUndefined();
    expect(movedWeekDays(dated, weekly.settings)).toEqual([thursday]);
    // A weekly change that removes no dated plan changes no single day.
    const edited = saveRunPlan(weekly.settings, thursday, thursday, [], true, {
      name: "Tempo",
      steps: [{ name: "Steady", metric: "time", target: 1500 }],
    });
    if ("error" in edited) throw Error(edited.error);
    expect(movedWeekDays(weekly.settings, edited.settings)).toEqual([]);
    // A dated plan that matches the repeating week changes no session.
    const same: Settings = {
      ...settings,
      dayPlans: { [thursday]: { type: "rest", routine: null } },
    };
    expect(movedWeekDays(same, { ...same, dayPlans: {} })).toEqual([]);
  });
});

describe("workout plan page", () => {
  test("shows the requested routine or the day's plan", () => {
    expect(planRoutine(settings, monday)?.routine.id).toBe(routineA.id);
    expect(planRoutine(settings, monday)?.intro).toBe(true);
    expect(planRoutine(settings, monday, routineB.id)?.routine.id).toBe(
      routineB.id,
    );
    // Tuesday is a run day.
    expect(planRoutine(settings, "2026-11-24")).toBeUndefined();
    expect(planRoutine(settings, "2026-11-24", routineB.id)?.routine.id).toBe(
      routineB.id,
    );
    expect(planRoutine(settings, "not-a-day", routineA.id)).toBeUndefined();
    expect(
      planRoutine(settings, monday, "00000000-0000-4000-8000-0000000000ff"),
    ).toBeUndefined();
  });

  test("a chosen session shows only its own routine", () => {
    expect(
      planRoutine(settings, monday, routineA.id, regularSessionId)?.routine.id,
    ).toBe(routineA.id);
    expect(
      planRoutine(settings, monday, routineB.id, regularSessionId),
    ).toBeUndefined();
    const added = {
      id: crypto.randomUUID(),
      type: "strength" as const,
      routine: routineB,
    };
    const removed: Settings = {
      ...settings,
      dayPlans: { [monday]: { type: "rest", routine: null } },
      extraSessions: { [monday]: [added] },
    };
    expect(
      planRoutine(removed, monday, routineA.id, regularSessionId),
    ).toBeUndefined();
    expect(planRoutine(removed, monday, undefined, added.id)?.routine.id).toBe(
      routineB.id,
    );
  });

  test("links a new workout to the session it completes", () => {
    const added = {
      id: crypto.randomUUID(),
      type: "strength" as const,
      routine: routineB,
    };
    const multiple: Settings = {
      ...settings,
      extraSessions: { [monday]: [added] },
    };
    const link = (
      routineId: string,
      sessionId?: string,
      records: RecordEntry[] = [],
      contract = 7,
      workoutDate = monday,
    ) =>
      workoutSessionLink(
        multiple,
        monday,
        workoutDate,
        routineId,
        sessionId,
        records,
        contract,
      );
    expect(link(routineA.id)).toBe(regularSessionId);
    expect(link(routineA.id, regularSessionId)).toBe(regularSessionId);
    expect(link(routineB.id, added.id)).toBe(added.id);
    // Another routine than the date's regular one is unlinked.
    expect(link(routineB.id)).toBeUndefined();
    // Contract 6 can't store the regular session's link.
    expect(link(routineA.id, undefined, [], 6)).toBeUndefined();
    // Done on another date, such as a future plan done today.
    expect(link(routineA.id, undefined, [], 7, "2026-11-22")).toBe(
      unplannedWorkoutSessionId,
    );
    expect(link(routineA.id, undefined, [], 6, "2026-11-22")).toBeUndefined();
    // A session that already has a result.
    const done = [
      record({ ...finishedWorkout(monday), planSessionId: regularSessionId }),
    ];
    expect(link(routineA.id, undefined, done)).toBe(unplannedWorkoutSessionId);
    expect(link(routineB.id, added.id, done)).toBe(added.id);
  });
});
