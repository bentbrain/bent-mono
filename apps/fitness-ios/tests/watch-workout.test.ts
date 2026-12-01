import { expect, test } from "bun:test";
import { createWorkout, defaultSettings, settingsId } from "@bent/fitness-contracts/domain";
import type { Entity, RecordEntry, Settings } from "@bent/fitness-contracts/domain";
import { startHold } from "../src/screens/week/workout/hold";
import { applyWatchCommand, watchSnapshot } from "../src/data/watch-workout";
import type { SyncState } from "../src/data/sync-engine";

const scope = "015b773b-464e-440f-8337-af9c40020001";
const workoutId = "015b773b-464e-440f-8337-af9c40020002";
const requestId = "015b773b-464e-440f-8337-af9c40020003";
const day = "2026-01-05";
const now = Date.parse(`${day}T10:09:00.000Z`);

function setup() {
  const settings: Settings = { ...defaultSettings(day, "UTC"), units: "lb" };
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const first = routine.exercises[0];
  if (!first) throw new Error("Missing exercise");
  settings.dayPlans = { [day]: { type: "strength", routine } };
  const workout = createWorkout(settings, routine, day, false, []);
  const settingsRecord = { id: settingsId, revision: 2, updatedAt: new Date(now).toISOString(), data: settings };
  const record = { id: workoutId, revision: 3, updatedAt: new Date(now).toISOString(), data: workout };
  let records: RecordEntry[] = [settingsRecord, record];
  const state: SyncState = {
    settings,
    get records() {
      return records;
    },
    ready: true,
    loaded: true,
    storedContract: 5,
    error: "",
    conflict: null,
    pending: 0,
    profilePending: false,
    saving: false,
    online: false,
    editorReset: 0,
    rejected: null,
  };
  const writes: Entity[] = [];
  return {
    workout,
    writes,
    removeWorkout: () => {
      records = [settingsRecord];
    },
    context: {
      state,
      now,
      scope,
      hold: null,
      hasDraft: () => false,
      latest: (id: string) => {
        const entry = records.find((value) => value.id === id);
        return { revision: entry?.revision ?? 0, data: entry?.data ?? null };
      },
      put: (data: Entity | null, id?: string, revision?: number) => {
        if (!data || !id || revision === undefined) return false;
        writes.push(data);
        records = [...records.filter((value) => value.id !== id), { ...record, data, id, revision: revision + 1 }];
        return true;
      },
    },
  };
}

const request = <Command>(command: Command, id = requestId, accountScope = scope) => ({
  version: 1,
  id,
  scope: accountScope,
  command,
});

test("a wrist set saves displayed pounds as kilograms and starts one rest, even offline", () => {
  const { context, workout, writes } = setup();
  const snap = watchSnapshot(context.state, scope, null, now);
  const next = "workout" in snap ? snap.workout.next : undefined;
  expect(next?.weight?.step).toBe(1);
  const done = request({
    action: "done",
    workoutId,
    revision: 3,
    exerciseIndex: 0,
    setIndex: 0,
    units: "lb",
    weight: 30,
    value: 10,
  });
  expect(applyWatchCommand(done, context)).toBeNull();
  const saved = writes[0];
  if (saved?.kind !== "workout") throw new Error("Expected workout");
  expect(saved.exercises[0]?.sets[0]?.loadKg).toBeCloseTo(13.6078, 4);
  expect(saved.exercises[0]?.sets[0]).toMatchObject({ done: true, value: 10, rir: 3, controlled: true });
  expect(saved.restUntil).toBe(now + (workout.exercises[0]?.prescription.rest ?? 0) * 1000);
  expect(applyWatchCommand(done, context)).toContain("Workout changed");
  expect(writes).toHaveLength(1);
  const skipRest = request({ action: "skipRest", workoutId, revision: 4 });
  expect(applyWatchCommand(skipRest, context)).toBeNull();
  const updated = watchSnapshot(context.state, scope, null, now);
  expect("workout" in updated && updated.workout).toMatchObject({
    revision: 5,
    restUntil: null,
    next: { setIndex: 1 },
  });
});

test("a start can be retried without creating a second workout and old sign-ins cannot edit", () => {
  const { context, writes, removeWorkout } = setup();
  removeWorkout();
  const snap = watchSnapshot(context.state, scope, null, now);
  expect("plan" in snap && snap.plan).toMatchObject({ day, planRevision: 2 });
  const start = request({ action: "start", day, planRevision: 2 });
  expect(applyWatchCommand(start, context)).toBeNull();
  expect(applyWatchCommand(start, context)).toBeNull();
  expect(applyWatchCommand(request(start.command, workoutId), context)).toContain("Workout changed");
  expect(applyWatchCommand(request(start.command, requestId, workoutId), context)).toContain("Open Fitness");
  expect(writes).toHaveLength(1);
});

test("a phone draft, a stale weight unit and a running hold protect the active set", () => {
  const { context, workout, writes } = setup();
  const done = request({
    action: "done",
    workoutId,
    revision: 3,
    exerciseIndex: 0,
    setIndex: 0,
    units: "lb",
    weight: 30,
    value: 10,
  });
  expect(applyWatchCommand(done, { ...context, hasDraft: () => true })).toContain("typed values");
  expect(applyWatchCommand(request({ ...done.command, units: "kg" }), context)).toContain("Workout changed");
  const timed = workout.exercises.findIndex((exercise) => exercise.prescription.mode === "seconds");
  const hold = startHold(workout, timed, 0, { seconds: 12.5, right: 20 }, now);
  if (!hold) throw new Error("Missing hold");
  const snap = watchSnapshot(context.state, scope, hold, now);
  expect("workout" in snap && snap.workout.hold?.phases).toEqual(
    hold.right === null
      ? [
          { title: "Get ready", endsAt: now + 5000 },
          { title: "Hold", endsAt: now + 17500 },
        ]
      : [
          { title: "Get ready", endsAt: now + 5000 },
          { title: "Hold left", endsAt: now + 17500 },
          { title: "Switch sides", endsAt: now + 22500 },
          { title: "Hold right", endsAt: now + 42500 },
        ],
  );
  expect(applyWatchCommand(done, { ...context, hold })).toContain("hold");
  expect(writes).toHaveLength(0);
});
