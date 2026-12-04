import { applySchema } from "./apply-schema";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { database, Pool, setDatabaseForTests } from "../src/server/db";
import { loadRecords, saveRecord } from "../src/server/store";
import { raiseStored } from "../scripts/contract-raise";
import { isolatedSchema } from "./isolated-schema";
import {
  addDays,
  createWorkout,
  defaultSettings,
  localDate,
  maximumExtraSessions,
  mondayOf,
  plannedSession,
  regularSessionId,
  reorganiseDays,
  settingsId,
  unplannedWorkoutSessionId,
} from "@bent/fitness-contracts/domain";
import {
  removeDaySession,
  resetWeek,
  saveExtraSession,
} from "@bent/fitness-contracts/week";
import type {
  Mutation,
  Settings,
  Workout,
} from "@bent/fitness-contracts/domain";
const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
if (configured)
  process.env.DATABASE_URL = process.env.FITNESS_TEST_DATABASE_URL;
beforeAll(async () => {
  if (configured) {
    const sql = database();
    await applySchema(sql);
  }
});
const ownerA = "integration:" + crypto.randomUUID(),
  ownerB = "integration:" + crypto.randomUUID(),
  ownerC = "integration:" + crypto.randomUUID(),
  ownerD = "integration:" + crypto.randomUUID(),
  ownerE = "integration:" + crypto.randomUUID(),
  ownerF = "integration:" + crypto.randomUUID();

test.skipIf(!configured)(
  "serialises changes to a planned session with the result it is linked to",
  async () => {
    const normal = database();
    const isolated = isolatedSchema("fitness_linked_saves", { database: true });
    await isolated.create();
    try {
      await applySchema(database());
      await raiseStored(new Pool(isolated.pool(), isolated.schema), 7, null);
      const date = localDate("UTC");
      const settings = defaultSettings(date, "UTC");
      const routine = settings.routines[0];
      if (!routine) throw Error("Expected a routine");
      const planSessionId = crypto.randomUUID();
      const runSessionId = crypto.randomUUID();
      function save(
        owner: string,
        data: Mutation["data"],
        id = crypto.randomUUID(),
        revision = 0,
      ) {
        return saveRecord(owner, {
          operationId: crypto.randomUUID(),
          id,
          revision,
          data,
        });
      }
      const planned = {
        ...settings,
        extraSessions: {
          [date]: [
            { id: planSessionId, type: "strength" as const, routine },
            { id: runSessionId, type: "run" as const },
          ],
        },
      };
      await save(ownerA, planned, settingsId);
      const draft = createWorkout(
        settings,
        routine,
        date,
        false,
        [],
        planSessionId,
      );
      const race = await Promise.all([
        save(ownerA, draft),
        save(ownerA, settings, settingsId, 1),
      ]);
      // Either the workout starts first and the sessions stay, or the
      // sessions go first and the workout is kept as unplanned.
      const live = await loadRecords(ownerA);
      const stored = live.find(({ id }) => id === settingsId)?.data;
      if (stored?.kind !== "settings") throw Error("Missing settings");
      const started = live.find(({ data }) => data.kind === "workout")?.data;
      if (race[1]?.status === "saved") {
        expect(race[0]?.status).toBe("saved");
        expect(stored.extraSessions).toBeUndefined();
        expect(started).toMatchObject({
          planSessionId: unplannedWorkoutSessionId,
        });
      } else {
        expect(race[0]?.status).toBe("saved");
        expect(stored.extraSessions?.[date]).toHaveLength(2);
        expect(started).toMatchObject({ planSessionId });
      }

      await save(ownerB, planned, settingsId);
      const run = {
        kind: "run" as const,
        date,
        minutes: 25,
        distanceKm: 5,
        notes: "",
        planSessionId: runSessionId,
      };
      const duplicate = await Promise.all([
        save(ownerB, run),
        save(ownerB, run),
      ]);
      expect(duplicate.map(({ status }) => status).sort()).toEqual([
        "conflict",
        "saved",
      ]);
      expect(
        (await loadRecords(ownerB)).filter(({ data }) => data.kind === "run"),
      ).toHaveLength(1);

      const completed = {
        ...draft,
        finishedAt: new Date().toISOString(),
        exercises: draft.exercises.map((exercise) => ({
          ...exercise,
          sets: exercise.sets.map((set) => ({ ...set, skipped: true })),
        })),
      };
      const workoutId = crypto.randomUUID();
      const correctionId = crypto.randomUUID();
      await save(ownerB, completed, workoutId);
      await save(
        ownerB,
        {
          kind: "workoutCorrection",
          workoutId,
          replacement: null,
          reason: "Removed from History.",
        },
        correctionId,
      );
      await save(ownerB, completed);
      await expect(save(ownerB, null, correctionId, 1)).rejects.toThrow(
        "already has a result",
      );
      const repeat = { ...completed, planSessionId: unplannedWorkoutSessionId };
      expect((await save(ownerB, repeat)).status).toBe("saved");
      expect((await save(ownerB, repeat)).status).toBe("saved");

      const sameDay: Settings = {
        ...planned,
        dayPlans: { [date]: { type: "strength", routine } },
        extraSessions: {
          [date]: [
            ...planned.extraSessions[date]!,
            ...Array.from({ length: maximumExtraSessions - 2 }, () => ({
              id: crypto.randomUUID(),
              type: "run" as const,
            })),
          ],
        },
      };
      const plan = plannedSession(sameDay, date, regularSessionId);
      if (!plan) throw Error("Expected a regular plan");
      const removed = removeDaySession(sameDay, date, date, [], {
        id: regularSessionId,
        plan,
      });
      if ("error" in removed) throw Error(removed.error);

      await save(ownerC, sameDay, settingsId);
      await save(ownerC, { ...run, planSessionId: runSessionId });
      expect((await save(ownerC, removed.settings, settingsId, 1)).status).toBe(
        "saved",
      );
      // A workout started offline for the removed session reaches Fitness
      // as its start, its sets and its finish. Each save keeps it, as
      // unplanned.
      const queuedId = crypto.randomUUID();
      const queuedStart = { ...draft, planSessionId: regularSessionId };
      const queuedSets = {
        ...queuedStart,
        exercises: queuedStart.exercises.map((exercise) => ({
          ...exercise,
          sets: exercise.sets.map((set) => ({ ...set, skipped: true })),
        })),
      };
      expect(await save(ownerC, queuedStart, queuedId)).toMatchObject({
        status: "saved",
        record: { data: { planSessionId: unplannedWorkoutSessionId } },
      });
      // Another device resets the week, which brings the session back.
      // The workout's queued changes still name it, and it stays unplanned.
      expect(await save(ownerC, sameDay, settingsId, 2)).toMatchObject({
        status: "saved",
      });
      expect(await save(ownerC, queuedSets, queuedId, 1)).toMatchObject({
        status: "saved",
        record: { data: { planSessionId: unplannedWorkoutSessionId } },
      });
      expect(
        await save(
          ownerC,
          { ...queuedSets, finishedAt: new Date().toISOString() },
          queuedId,
          2,
        ),
      ).toMatchObject({
        status: "saved",
        record: {
          revision: 3,
          data: { planSessionId: unplannedWorkoutSessionId },
        },
      });
      expect((await save(ownerC, removed.settings, settingsId, 3)).status).toBe(
        "saved",
      );
      // A finished result for the removed session stays, as unplanned.
      const finishedId = crypto.randomUUID();
      expect(
        await save(
          ownerC,
          { ...completed, planSessionId: regularSessionId },
          finishedId,
        ),
      ).toMatchObject({ status: "saved" });
      const runId = crypto.randomUUID();
      const gone = crypto.randomUUID();
      expect(
        await save(ownerC, { ...run, planSessionId: gone }, runId),
      ).toMatchObject({ status: "saved" });
      const kept = await loadRecords(ownerC);
      expect(kept.find(({ id }) => id === finishedId)?.data).toMatchObject({
        planSessionId: unplannedWorkoutSessionId,
      });
      const keptRun = kept.find(({ id }) => id === runId)?.data;
      expect(keptRun).toMatchObject({ kind: "run", unplanned: true });
      expect(keptRun).not.toHaveProperty("planSessionId");
      const refilled = saveExtraSession(
        removed.settings,
        date,
        date,
        await loadRecords(ownerC),
        { add: { id: crypto.randomUUID(), type: "run" } },
      );
      if ("error" in refilled) throw Error(refilled.error);
      expect(
        await save(ownerC, refilled.settings, settingsId, 4),
      ).toMatchObject({
        status: "saved",
      });

      // Another device can't change the steps of a run that has a result.
      const resteppedRun = {
        ...planned,
        extraSessions: {
          [date]: [
            planned.extraSessions[date]![0]!,
            {
              id: runSessionId,
              type: "run" as const,
              run: {
                name: "Tempo",
                steps: [
                  { name: "Tempo", metric: "distance" as const, target: 3000 },
                ],
              },
            },
          ],
        },
      };
      expect(await save(ownerB, resteppedRun, settingsId, 1)).toMatchObject({
        status: "conflict",
        reason: "week_activity",
      });

      await save(ownerD, sameDay, settingsId);
      await save(ownerD, { ...draft, planSessionId: regularSessionId });
      expect(await save(ownerD, removed.settings, settingsId, 1)).toMatchObject(
        {
          status: "conflict",
          current: { id: settingsId, revision: 1 },
          reason: "week_activity",
        },
      );
    } finally {
      await isolated.drop();
      setDatabaseForTests(normal);
    }
  },
);
test.skipIf(!configured)(
  "a queued correction follows its workout once Fitness keeps it as unplanned",
  async () => {
    const normal = database();
    const isolated = isolatedSchema("fitness_unplanned_correction", {
      database: true,
    });
    await isolated.create();
    try {
      await applySchema(database());
      await raiseStored(new Pool(isolated.pool(), isolated.schema), 7, null);
      const date = localDate("UTC");
      const settings = defaultSettings(date, "UTC");
      const routine = settings.routines[0];
      if (!routine) throw Error("Expected a routine");
      const sessionId = crypto.randomUUID();
      function save(data: Mutation["data"], id = crypto.randomUUID()) {
        return saveRecord(ownerF, {
          operationId: crypto.randomUUID(),
          id,
          revision: 0,
          data,
        });
      }
      await saveRecord(ownerF, {
        operationId: crypto.randomUUID(),
        id: settingsId,
        revision: 0,
        data: settings,
      });
      // The iPhone finished a workout for an added session that another
      // device removed before the workout synced. The plan no longer has it.
      const draft = createWorkout(
        settings,
        routine,
        date,
        false,
        [],
        sessionId,
      );
      const completed: Workout = {
        ...draft,
        finishedAt: new Date().toISOString(),
        exercises: draft.exercises.map((exercise) => ({
          ...exercise,
          sets: exercise.sets.map((set) => ({ ...set, skipped: true })),
        })),
      };
      const workoutId = crypto.randomUUID();
      const stored = await save(completed, workoutId);
      if (stored.status !== "saved") throw Error("Expected the workout");
      expect(stored.record?.data).toMatchObject({
        planSessionId: unplannedWorkoutSessionId,
      });
      // A correction queued against the workout as the iPhone showed it.
      const corrected = await save({
        kind: "workoutCorrection",
        workoutId,
        replacement: { ...completed, notes: "Felt strong." },
        reason: "Edited in History.",
      });
      if (corrected.status !== "saved") throw Error("Expected the correction");
      expect(corrected.record?.data).toMatchObject({
        replacement: {
          notes: "Felt strong.",
          planSessionId: unplannedWorkoutSessionId,
        },
      });
    } finally {
      await isolated.drop();
      setDatabaseForTests(normal);
    }
  },
);
afterAll(async () => {
  if (!configured) return;
  const sql = database();
  for (const owner of [ownerA, ownerB, ownerC, ownerD, ownerE, ownerF]) {
    await sql`DELETE FROM fitness_operations WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_records WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_accounts WHERE owner_id=${owner}`;
  }
});

test.skipIf(!configured)(
  "week reordering refuses a planned day that gained activity after it was opened",
  async () => {
    const today = localDate("UTC");
    const first = today === mondayOf(today) ? today : addDays(today, -1);
    const second = addDays(first, 1);
    // The repeating week rests, so the dated run is the day's only session.
    const settings: Settings = {
      ...defaultSettings(addDays(today, -28), "UTC"),
      schedule: Array.from({ length: 7 }, () => "rest" as const),
      dayPlans: {
        [first]: { type: "run", routine: null },
        [second]: { type: "rest", routine: null },
      },
    };
    expect((await write(ownerE, settingsId, 0, settings)).status).toBe("saved");
    const proposed = reorganiseDays(settings, first, second, first, []);

    const run = await write(ownerE, crypto.randomUUID(), 0, {
      kind: "run",
      date: first,
      minutes: 20,
      distanceKm: 3,
      notes: "",
    });
    expect(run.status).toBe("saved");
    expect(await write(ownerE, settingsId, 1, proposed)).toMatchObject({
      status: "conflict",
      reason: "week_activity",
      current: { id: settingsId, revision: 1, data: settings },
    });
    expect(await loadRecords(ownerE)).toContainEqual(
      expect.objectContaining({ id: settingsId, revision: 1, data: settings }),
    );
    const changedUnits: Settings = { ...settings, units: "lb" };
    expect((await write(ownerE, settingsId, 1, changedUnits)).status).toBe(
      "saved",
    );
    // Removing the dated plan from the day with the run would leave the run
    // without the session it completed.
    expect(
      await write(ownerE, settingsId, 2, { ...changedUnits, dayPlans: {} }),
    ).toMatchObject({
      status: "conflict",
      reason: "week_activity",
      current: { id: settingsId, revision: 2, data: changedUnits },
    });
    const reset = resetWeek(
      changedUnits,
      [first, second],
      await loadRecords(ownerE),
    );
    expect(reset.dayPlans).toEqual({
      [first]: { type: "run", routine: null },
    });
    expect((await write(ownerE, settingsId, 2, reset)).status).toBe("saved");
  },
);
test.skipIf(!configured)(
  "reset refuses a day that a workout correction moved a result to",
  async () => {
    const today = localDate("UTC");
    const day = addDays(today, -1);
    const recorded = addDays(today, -2);
    const defaults = defaultSettings(addDays(today, -28), "UTC");
    const routine = defaults.routines[0];
    if (!routine) throw Error("Expected a routine");
    const settings: Settings = {
      ...defaults,
      schedule: Array.from({ length: 7 }, () => "rest" as const),
      dayPlans: { [day]: { type: "strength", routine } },
    };
    expect((await write(ownerF, settingsId, 0, settings)).status).toBe("saved");
    const workoutId = crypto.randomUUID();
    const workout = finished(recorded);
    expect((await write(ownerF, workoutId, 0, workout)).status).toBe("saved");
    // A reset made before the correction sees no activity on the day.
    const reset = resetWeek(settings, [day], await loadRecords(ownerF));
    expect(reset.dayPlans).toEqual({});
    const moved = { ...workout, date: day };
    expect(
      (
        await write(
          ownerF,
          crypto.randomUUID(),
          0,
          correction(workoutId, moved),
        )
      ).status,
    ).toBe("saved");
    expect(await write(ownerF, settingsId, 1, reset)).toMatchObject({
      status: "conflict",
      reason: "week_activity",
    });
    expect(
      resetWeek(settings, [day], await loadRecords(ownerF)).dayPlans,
    ).toEqual(settings.dayPlans);
  },
);
test.skipIf(!configured).each([
  ["with an empty destination", "empty"],
  ["with the same session ID on both dates", "reused"],
  ["with the same sessions in different orders", "order"],
] as const)(
  "week reordering refuses moving an added session off a day that gained activity %s",
  async (_case, variant) => {
    const normal = database();
    const isolated = isolatedSchema("fitness_week_activity", {
      database: true,
    });
    await isolated.create();
    try {
      await applySchema(database());
      await raiseStored(new Pool(isolated.pool(), isolated.schema), 7, null);
      const first = mondayOf(localDate("UTC"));
      const second = addDays(first, 1);
      const extra = { id: crypto.randomUUID(), type: "run" as const };
      const defaults = defaultSettings(addDays(first, -28), "UTC");
      const routine = defaults.routines[0];
      if (!routine) throw Error("Expected a routine");
      const strength = {
        id: crypto.randomUUID(),
        type: "strength" as const,
        routine,
      };
      const firstSessions = variant === "order" ? [extra, strength] : [extra];
      const secondSessions =
        variant === "order"
          ? [strength, extra]
          : variant === "reused"
            ? [{ ...strength, id: extra.id }]
            : undefined;
      const settings: Settings = {
        ...defaults,
        dayPlans: {
          [first]: { type: "rest", routine: null },
          [second]: { type: "rest", routine: null },
        },
        extraSessions: {
          [first]: firstSessions,
          ...(secondSessions ? { [second]: secondSessions } : {}),
        },
      };
      expect((await write(ownerE, settingsId, 0, settings)).status).toBe(
        "saved",
      );
      const proposed = reorganiseDays(settings, first, second, first, []);
      const run = await write(ownerE, crypto.randomUUID(), 0, {
        kind: "run",
        date: first,
        minutes: 20,
        distanceKm: 3,
        notes: "",
      });
      expect(run.status).toBe("saved");
      expect(await write(ownerE, settingsId, 1, proposed)).toMatchObject({
        status: "conflict",
        reason: "week_activity",
        current: { id: settingsId, revision: 1, data: settings },
      });
      const addedOnSameDay = {
        ...settings,
        extraSessions: {
          ...settings.extraSessions,
          [first]: [...firstSessions, { ...extra, id: crypto.randomUUID() }],
        },
      };
      expect((await write(ownerE, settingsId, 1, addedOnSameDay)).status).toBe(
        "saved",
      );
    } finally {
      await isolated.drop();
      setDatabaseForTests(normal);
    }
  },
);

test.skipIf(!configured)(
  "reset week retains the recorded session when its ID also appeared on another day",
  async () => {
    const normal = database();
    const isolated = isolatedSchema("fitness_week_reset", { database: true });
    await isolated.create();
    try {
      await applySchema(database());
      await raiseStored(new Pool(isolated.pool(), isolated.schema), 7, null);
      const first = mondayOf(localDate("UTC"));
      const second = addDays(first, 1);
      const defaults = defaultSettings(addDays(first, -28), "UTC");
      const routine = defaults.routines[0];
      if (!routine) throw Error("Expected a routine");
      const extra = { id: crypto.randomUUID(), type: "run" as const };
      const settings: Settings = {
        ...defaults,
        dayPlans: {
          [first]: { type: "rest", routine: null },
          [second]: { type: "rest", routine: null },
        },
        extraSessions: {
          [first]: [extra],
          [second]: [
            extra,
            { id: crypto.randomUUID(), type: "strength", routine },
          ],
        },
      };
      expect((await write(ownerE, settingsId, 0, settings)).status).toBe(
        "saved",
      );
      const staleSwap = reorganiseDays(settings, first, second, first, []);
      expect(
        (
          await write(ownerE, crypto.randomUUID(), 0, {
            kind: "run",
            date: second,
            minutes: 20,
            distanceKm: 3,
            notes: "",
            planSessionId: extra.id,
          })
        ).status,
      ).toBe("saved");
      expect(await write(ownerE, settingsId, 1, staleSwap)).toMatchObject({
        status: "conflict",
        reason: "week_activity",
      });
      // Tuesday has the run, so only Monday resets.
      const reset = resetWeek(
        settings,
        [first, second],
        await loadRecords(ownerE),
      );
      expect(reset.dayPlans).toEqual({
        [second]: { type: "rest", routine: null },
      });
      expect(reset.extraSessions).toEqual({
        [second]: settings.extraSessions?.[second] ?? [],
      });
      expect(await write(ownerE, settingsId, 1, reset)).toMatchObject({
        status: "saved",
        record: { revision: 2, data: reset },
      });
    } finally {
      await isolated.drop();
      setDatabaseForTests(normal);
    }
  },
);

test.skipIf(!configured)(
  "real Postgres isolates owners, deduplicates retries, rejects stale writes and preserves deletion revisions",
  async () => {
    const id = crypto.randomUUID();
    const request = {
      id,
      operationId: crypto.randomUUID(),
      revision: 0,
      data: { kind: "weight", date: "2026-01-05", kg: 70 },
    };
    // Validation enters through the same function used by authenticated server actions.
    const first = await saveRecord(ownerA, {
      ...request,
      data: { kind: "weight", date: "2026-01-05", kg: 70 },
    });
    if (first.status !== "saved") throw new Error("The first save conflicted");
    // A retry returns the first reply's status, with the record as it is now.
    expect(
      await saveRecord(ownerA, {
        ...request,
        data: { kind: "weight", date: "2026-01-05", kg: 70 },
      }),
    ).toEqual({
      status: "saved",
      record: first.record,
      replayed: { current: first.record },
      contract: 4,
    });
    expect(first.first).toBe(true);
    expect(await loadRecords(ownerB)).toEqual([]);
    expect(
      (
        await saveRecord(ownerB, {
          operationId: crypto.randomUUID(),
          id,
          revision: 1,
          data: null,
        })
      ).status,
    ).toBe("conflict");
    const results = await Promise.all(
      [71, 72].map((kg) =>
        saveRecord(ownerA, {
          id,
          operationId: crypto.randomUUID(),
          revision: 1,
          data: { kind: "weight", date: "2026-01-05", kg },
        }),
      ),
    );
    expect(results.filter((r) => r.status === "saved")).toHaveLength(1);
    expect(results.filter((r) => r.status === "conflict")).toHaveLength(1);
    expect(
      (
        await saveRecord(ownerA, {
          id,
          operationId: crypto.randomUUID(),
          revision: 2,
          data: null,
        })
      ).status,
    ).toBe("saved");
    expect(
      (
        await saveRecord(ownerA, {
          id,
          operationId: crypto.randomUUID(),
          revision: 0,
          data: { kind: "weight", date: "2026-01-05", kg: 73 },
        })
      ).status,
    ).toBe("conflict");
    expect(await loadRecords(ownerA)).toEqual([]);
    await expect(
      saveRecord(ownerA, {
        id,
        operationId: crypto.randomUUID(),
        revision: 3,
        data: defaultSettings("2026-01-05", "UTC"),
      }),
    ).rejects.toThrow("Invalid settings");
    expect(
      (
        await saveRecord(ownerA, {
          id: settingsId,
          operationId: crypto.randomUUID(),
          revision: 0,
          data: defaultSettings("2026-01-05", "UTC"),
        })
      ).status,
    ).toBe("saved");
  },
);

test.skipIf(!configured)(
  "completed workouts reject edits, deletion and replacement",
  async () => {
    const settings = defaultSettings("2026-01-05", "UTC");
    const routine = settings.routines[0];
    if (!routine) throw new Error("Missing routine");
    const workout = createWorkout(settings, routine, "2026-01-05", true, []);
    workout.exercises.forEach((exercise) =>
      exercise.sets.forEach((set) => {
        set.done = true;
      }),
    );
    workout.finishedAt = new Date().toISOString();
    const id = crypto.randomUUID();
    expect(
      (
        await saveRecord(ownerA, {
          id,
          operationId: crypto.randomUUID(),
          revision: 0,
          data: workout,
        })
      ).status,
    ).toBe("saved");
    for (const data of [null, { ...workout, notes: "Changed result" }]) {
      await expect(
        saveRecord(ownerA, {
          id,
          operationId: crypto.randomUUID(),
          revision: 1,
          data,
        }),
      ).rejects.toThrow("Completed workouts keep their original results.");
    }
    expect(
      (await loadRecords(ownerA)).find((entry) => entry.id === id)?.data,
    ).toEqual(workout);
  },
);

function finished(date: string) {
  const settings = defaultSettings("2026-01-05", "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = createWorkout(settings, routine, date, false, []);
  for (const exercise of workout.exercises)
    for (const set of exercise.sets) set.done = true;
  workout.finishedAt = `${date}T08:00:00.000Z`;
  return workout;
}
function write(
  owner: string,
  id: string,
  revision: number,
  data: Mutation["data"],
) {
  return saveRecord(owner, {
    id,
    revision,
    data,
    operationId: crypto.randomUUID(),
  });
}
function correction(workoutId: string, replacement: Workout | null) {
  return {
    kind: "workoutCorrection" as const,
    workoutId,
    replacement,
    reason: "Entered the wrong weight",
  };
}

test.skipIf(!configured)(
  "workout corrections keep originals immutable, stay owner-scoped and reject duplicate or stale edits",
  async () => {
    const workoutId = crypto.randomUUID();
    const original = finished("2026-01-05");
    expect((await write(ownerC, workoutId, 0, original)).status).toBe("saved");
    const lighter = structuredClone(original);
    for (const set of lighter.exercises[0]?.sets ?? []) set.loadKg = 4;

    // Another account cannot target this workout, even with its ID.
    await expect(
      write(ownerD, crypto.randomUUID(), 0, correction(workoutId, lighter)),
    ).rejects.toThrow("Choose one of your completed workouts to correct.");
    expect(await loadRecords(ownerD)).toEqual([]);

    // Two devices creating a correction at once: one saves, one conflicts.
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    const concurrent = await Promise.all(
      [first, second].map((id) =>
        write(ownerC, id, 0, correction(workoutId, lighter)),
      ),
    );
    expect(concurrent.map((r) => r.status).sort()).toEqual([
      "conflict",
      "saved",
    ]);
    const savedIndex = concurrent.findIndex((r) => r.status === "saved");
    const active = savedIndex === 0 ? first : second;
    const other = savedIndex === 0 ? second : first;
    const duplicate = concurrent[savedIndex === 0 ? 1 : 0];
    expect(
      duplicate?.status === "conflict" ? duplicate.current?.id : null,
    ).toBe(active);
    expect(
      (await write(ownerC, other, 0, correction(workoutId, lighter))).status,
    ).toBe("conflict");

    // Stale and retargeted edits are rejected.
    expect(
      (await write(ownerC, active, 0, correction(workoutId, original))).status,
    ).toBe("conflict");
    const secondWorkout = crypto.randomUUID();
    expect(
      (await write(ownerC, secondWorkout, 0, finished("2026-01-06"))).status,
    ).toBe("saved");
    await expect(
      write(ownerC, active, 1, correction(secondWorkout, lighter)),
    ).rejects.toThrow("A correction stays linked to its original workout.");
    const renamed = { ...structuredClone(lighter), name: "Other routine" };
    await expect(
      write(ownerC, active, 1, correction(workoutId, renamed)),
    ).rejects.toThrow(
      "A correction can change the workout date, set results and notes only.",
    );

    // Drafts and other record types cannot be corrected.
    const draftId = crypto.randomUUID();
    const draft = { ...finished("2026-01-07"), finishedAt: null };
    for (const exercise of draft.exercises)
      for (const set of exercise.sets) set.done = false;
    expect((await write(ownerC, draftId, 0, draft)).status).toBe("saved");
    await expect(
      write(ownerC, crypto.randomUUID(), 0, correction(draftId, lighter)),
    ).rejects.toThrow("Choose one of your completed workouts to correct.");

    // Removing, then restoring, never changes the original record.
    expect(
      (await write(ownerC, active, 1, correction(workoutId, null))).status,
    ).toBe("saved");
    for (const data of [null, { ...original, notes: "Changed" }])
      await expect(write(ownerC, workoutId, 1, data)).rejects.toThrow(
        "Completed workouts keep their original results.",
      );
    expect((await write(ownerC, active, 2, null)).status).toBe("saved");
    const restored = await loadRecords(ownerC);
    expect(restored.find((r) => r.id === workoutId)?.data).toEqual(original);
    expect(restored.some((r) => r.data.kind === "workoutCorrection")).toBe(
      false,
    );
    // After a restore, a new correction can be made.
    expect(
      (
        await write(
          ownerC,
          crypto.randomUUID(),
          0,
          correction(workoutId, lighter),
        )
      ).status,
    ).toBe("saved");
  },
);

test.skipIf(!configured)(
  "activity dates cannot be after the owner's local day, and existing drafts stay editable",
  async () => {
    const zone = "Pacific/Kiritimati";
    const settings = defaultSettings("2026-01-05", zone);
    expect((await write(ownerD, settingsId, 0, settings)).status).toBe("saved");
    const today = localDate(zone);
    const tomorrow = addDays(today, 1);
    const run = (date: string) => ({
      kind: "run" as const,
      date,
      minutes: 20,
      distanceKm: 3,
      notes: "",
    });
    expect(
      (await write(ownerD, crypto.randomUUID(), 0, run(today))).status,
    ).toBe("saved");
    await expect(
      write(ownerD, crypto.randomUUID(), 0, run(tomorrow)),
    ).rejects.toThrow("Record training on today or an earlier date.");
    // An owner on UTC is a day behind Kiritimati for most of the UTC day.
    if (today > localDate("UTC"))
      await expect(
        write(ownerC, crypto.randomUUID(), 0, run(today)),
      ).rejects.toThrow("Record training on today or an earlier date.");
    const future = { ...finished(tomorrow), finishedAt: null };
    for (const exercise of future.exercises)
      for (const set of exercise.sets) set.done = false;
    await expect(write(ownerD, crypto.randomUUID(), 0, future)).rejects.toThrow(
      "Record training on today or an earlier date.",
    );
    const workoutId = crypto.randomUUID();
    const original = finished(today);
    expect((await write(ownerD, workoutId, 0, original)).status).toBe("saved");
    const moved = { ...structuredClone(original), date: tomorrow };
    await expect(
      write(ownerD, crypto.randomUUID(), 0, correction(workoutId, moved)),
    ).rejects.toThrow("Record training on today or an earlier date.");
    const earlier = { ...structuredClone(original), date: addDays(today, -1) };
    expect(
      (
        await write(
          ownerD,
          crypto.randomUUID(),
          0,
          correction(workoutId, earlier),
        )
      ).status,
    ).toBe("saved");
    // A draft created before this rule keeps its date and can still be saved.
    const legacyId = crypto.randomUUID();
    const sql = database();
    await sql`INSERT INTO fitness_records(owner_id,id,revision,data,deleted) VALUES(${ownerD},${legacyId},1,${sql.json(future)},false)`;
    const updated = { ...future, notes: "Still editable" };
    expect((await write(ownerD, legacyId, 1, updated)).status).toBe("saved");
    await expect(
      write(ownerD, legacyId, 2, { ...updated, date: addDays(tomorrow, 1) }),
    ).rejects.toThrow("Record training on today or an earlier date.");
  },
);
