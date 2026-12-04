import { expect, test } from "bun:test";
import {
  createWorkout,
  defaultSettings,
  settingsId,
  settingsSchema,
  withNutrient,
} from "@bent/fitness-contracts/domain";
import type { Entity, RecordEntry, Settings } from "@bent/fitness-contracts/domain";
import { startHold } from "../src/screens/week/workout/hold";
import { applyWatchCommand, createWatchSnapshot, runWatchRefresh, watchSnapshot } from "../src/data/watch-workout";
import type { SyncState } from "../src/data/sync-engine";

const scope = "015b773b-464e-440f-8337-af9c40020001";
const workoutId = "015b773b-464e-440f-8337-af9c40020002";
const requestId = "015b773b-464e-440f-8337-af9c40020003";
const identity = "015b773b-464e-440f-8337-af9c40020004";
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
    replaceWorkout: (data: typeof workout) => {
      records = [settingsRecord, { ...record, data }];
    },
    context: {
      state,
      now,
      scope,
      identity,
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
  identity,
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

test("a start from the Watch's upper-case request ID saves and retries under the lower-case ID", () => {
  const { context, writes, removeWorkout } = setup();
  removeWorkout();
  const upper = crypto.randomUUID().toUpperCase();
  const start = request({ action: "start", day, planRevision: 2 }, upper);
  expect(applyWatchCommand(start, context)).toBeNull();
  const snap = watchSnapshot(context.state, scope, null, now);
  expect("workout" in snap && snap.workout.workoutId).toBe(upper.toLowerCase());
  expect(applyWatchCommand(start, context)).toBeNull();
  expect(writes).toHaveLength(1);
  const skip = request({ action: "skip", workoutId: upper, revision: 1, exerciseIndex: 0, setIndex: 0 });
  expect(applyWatchCommand(skip, context)).toBeNull();
  expect(writes).toHaveLength(2);
});

test("a workout an older build queued under an upper-case ID keeps its wrist controls", () => {
  const { context, workout, writes, removeWorkout } = setup();
  removeWorkout();
  const upper = crypto.randomUUID().toUpperCase();
  context.put(workout, upper, 0);
  writes.length = 0;
  const start = request({ action: "start", day, planRevision: 2 }, upper);
  expect(applyWatchCommand(start, context)).toBeNull();
  const skip = request({ action: "skip", workoutId: upper, revision: 1, exerciseIndex: 0, setIndex: 0 });
  expect(applyWatchCommand(skip, context)).toBeNull();
  expect(writes).toHaveLength(1);
  expect(context.latest(upper).revision).toBe(2);
  expect(context.latest(upper.toLowerCase()).revision).toBe(0);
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

test("a cloud replacement at the same revision invalidates the set displayed on the watch", () => {
  const { context, workout, replaceWorkout, writes } = setup();
  const snapshotFor = createWatchSnapshot(scope);
  const original = snapshotFor(context.state, null, now);
  expect(snapshotFor(context.state, null, now + 1000).identity).toBe(original.identity);
  const replacement = structuredClone(workout);
  const firstSet = replacement.exercises[0]?.sets[0];
  if (!firstSet) throw new Error("Missing set");
  firstSet.value = 18;
  replaceWorkout(replacement);
  const current = snapshotFor(context.state, null, now);
  expect(current.identity).not.toBe(original.identity);
  expect("workout" in current && current.workout).toMatchObject({ revision: 3, next: { value: 18 } });

  const stale = request({
    action: "done",
    workoutId,
    revision: 3,
    exerciseIndex: 0,
    setIndex: 0,
    units: "lb",
    value: 8,
  });
  expect(
    applyWatchCommand({ ...stale, identity: original.identity }, { ...context, identity: current.identity }),
  ).toContain("Workout changed");
  expect(writes).toHaveLength(0);
});

test("an unfinished two-sided set can show an empty right side and requires a result on that side", () => {
  const { context, workout, replaceWorkout, writes } = setup();
  const replacement = structuredClone(workout);
  const exercise = replacement.exercises[0];
  const firstSet = exercise?.sets[0];
  if (!exercise || !firstSet) throw new Error("Missing set");
  exercise.prescription.side = true;
  firstSet.right = null;
  replaceWorkout(replacement);

  const snap = watchSnapshot(context.state, scope, null, now);
  expect("workout" in snap && snap.workout.next).toMatchObject({ side: true, right: null });
  const done = { action: "done", workoutId, revision: 3, exerciseIndex: 0, setIndex: 0, units: "lb", value: 8 };
  expect(applyWatchCommand(request(done), context)).toContain("Workout changed");
  expect(writes).toHaveLength(0);
  expect(applyWatchCommand(request({ ...done, right: 7 }), context)).toBeNull();
  expect(writes[0]).toMatchObject({
    exercises: expect.arrayContaining([
      expect.objectContaining({
        sets: expect.arrayContaining([expect.objectContaining({ value: 8, right: 7, done: true })]),
      }),
    ]),
  });
});

test("refresh computes the plan for the current account day", () => {
  const { context, removeWorkout } = setup();
  removeWorkout();
  const snapshotFor = createWatchSnapshot(scope);
  const morning = snapshotFor(context.state, null, now);
  const nextDay = snapshotFor(context.state, null, now + 86_400_000);
  expect("plan" in morning && morning.plan).toMatchObject({ day });
  expect(nextDay.identity).not.toBe(morning.identity);
  expect("plan" in nextDay && nextDay.plan?.day).not.toBe(day);
});

test("Ket celebrates a finished run and food totals follow the account day", () => {
  const { context, removeWorkout } = setup();
  const { state } = context;
  const snapshotFor = createWatchSnapshot(scope);
  expect(snapshotFor(state, null, now)).not.toHaveProperty("food");
  removeWorkout();
  const settings = withNutrient(defaultSettings(day, "Australia/Brisbane"), "fibre", 30);
  settings.dayPlans = { [day]: { type: "run", routine: null }, "2026-01-06": { type: "rest", routine: null } };
  const run: RecordEntry = {
    id: workoutId,
    revision: 1,
    updatedAt: new Date(now).toISOString(),
    data: { kind: "run", date: day, minutes: 30, distanceKm: 5, notes: "" },
  };
  const meal: RecordEntry = {
    ...run,
    id: requestId,
    data: { kind: "meal", date: day, name: "Synthetic meal", calories: 450, protein: 32, fibre: 8 },
  };
  const withoutFood = snapshotFor({ ...state, settings, records: [run] }, null, now);
  const fed = { ...state, settings, records: [run, meal] };
  const end = Date.parse("2026-01-05T14:00:00Z");
  expect(snapshotFor(fed, null, now)).toMatchObject({
    identity: withoutFood.identity,
    title: "Easy run",
    status: "Done",
    ket: "celebrate",
    food: {
      end,
      calories: { value: 450 },
      protein: { value: 32 },
      nutrients: [{ label: "Fibre", value: 8, target: 30 }],
    },
  });
  expect(snapshotFor(fed, null, end)).toMatchObject({
    title: "Rest",
    ket: "rest",
    food: { calories: { value: 0 }, protein: { value: 0 }, nutrients: [{ value: 0 }] },
  });
  expect(snapshotFor({ ...fed, ready: false }, null, now)).not.toHaveProperty("food");
});

test("a meal edit and a nutrition settings save leave the displayed Start button valid", () => {
  const { context, removeWorkout } = setup();
  removeWorkout();
  const { state } = context;
  const snapshotFor = createWatchSnapshot(scope);
  const before = snapshotFor(state, null, now);
  const meal: RecordEntry = {
    id: workoutId,
    revision: 1,
    updatedAt: new Date(now).toISOString(),
    data: { kind: "meal", date: day, name: "Synthetic meal", calories: 450, protein: 32 },
  };
  const withMeal = { ...state, records: [...state.records, meal] };
  expect(snapshotFor(withMeal, null, now)).toMatchObject({
    identity: before.identity,
    ket: "nudge",
    plan: { day, planRevision: 2 },
    food: { calories: { value: 450 } },
  });
  if (!state.settings) throw new Error("Missing settings");
  const settings = { ...withNutrient(state.settings, "fibre", 30), calories: 2200, protein: 150 };
  const updated = {
    ...withMeal,
    settings,
    records: withMeal.records.map((record) =>
      record.id === settingsId ? { ...record, revision: record.revision + 1, data: settings } : record,
    ),
  };
  const after = snapshotFor(updated, null, now);
  expect(after).toMatchObject({
    identity: before.identity,
    plan: { day, planRevision: 3 },
    food: { calories: { target: 2200 }, protein: { target: 150 }, nutrients: [{ label: "Fibre", target: 30 }] },
  });
  const start = request({ action: "start", day, planRevision: 2 });
  expect(
    applyWatchCommand(
      { ...start, identity: before.identity },
      { ...context, state: updated, identity: after.identity },
    ),
  ).toBeNull();
});

test("Start rejects a same-revision replacement plan with different prescribed reps", () => {
  const { context, removeWorkout, writes } = setup();
  removeWorkout();
  const settings = context.state.settings;
  if (!settings) throw new Error("Missing settings");
  const revised = structuredClone(settings);
  const prescription = revised.dayPlans?.[day]?.routine?.exercises[0];
  if (!prescription) throw new Error("Missing prescription");
  prescription.min = 15;
  prescription.max = 15;

  // The cloud copy can become actionable before a reload succeeds. The
  // visible plan, its record revision and the editor reset are identical.
  const replacement: SyncState = {
    ...context.state,
    settings: revised,
    records: context.state.records.map((record) => (record.id === settingsId ? { ...record, data: revised } : record)),
  };
  expect(watchSnapshot(replacement, scope, null, now)).toEqual(watchSnapshot(context.state, scope, null, now));
  const snapshotFor = createWatchSnapshot(scope);
  const original = snapshotFor(context.state, null, now);
  const current = snapshotFor(replacement, null, now);
  const stale = { ...request({ action: "start", day, planRevision: 2 }), identity: original.identity };
  expect(applyWatchCommand(stale, { ...context, state: replacement, identity: current.identity })).toContain(
    "Workout changed",
  );
  expect(writes).toHaveLength(0);

  expect(
    applyWatchCommand(
      { ...stale, identity: current.identity },
      { ...context, state: replacement, identity: current.identity },
    ),
  ).toBeNull();
  expect(writes[0]).toMatchObject({
    exercises: expect.arrayContaining([
      expect.objectContaining({ sets: expect.arrayContaining([expect.objectContaining({ value: 15 })]) }),
    ]),
  });
});

test("the Watch receives today's structured run with a sign-in scope and an expiry", () => {
  const { context } = setup();
  const run = {
    name: "Trail intervals",
    distanceGoalMetres: 5000,
    steps: [{ name: "Warm up", metric: "time", target: 300 }],
  };
  const settings = settingsSchema.parse({
    ...context.state.settings,
    dayPlans: { [day]: { type: "run", routine: null, run } },
  });
  const state: SyncState = { ...context.state, settings, records: [] };
  expect(watchSnapshot(state, scope, null, now)).toMatchObject({
    title: "Trail intervals",
    running: { day, scope, expiresAt: Date.parse("2026-01-06T00:00:00Z"), run, distanceGoalMetres: 5000 },
  });
  const spoken = watchSnapshot(state, scope, null, now);
  expect(spoken).toHaveProperty("running");
  expect(spoken).not.toHaveProperty("running.watchSpeech");
  // A silent Apple Watch leaves every cue to iPhone.
  const quiet = { ...state, settings: { ...settings, watchSpeech: false } };
  expect(watchSnapshot(quiet, scope, null, now)).toMatchObject({ running: { watchSpeech: false } });
  expect(watchSnapshot(context.state, scope, null, now)).not.toHaveProperty("running");
  expect(
    watchSnapshot(
      {
        ...state,
        records: [
          {
            id: requestId,
            revision: 1,
            updatedAt: new Date(now).toISOString(),
            data: { kind: "run", date: day, minutes: 10, distanceKm: 1, notes: "" },
          },
        ],
      },
      scope,
      null,
      now,
    ),
  ).not.toHaveProperty("running");
});

test("finished strength workout IDs are shared with the Watch so it saves finished sessions and discards deleted drafts", () => {
  const { context, workout, replaceWorkout, removeWorkout } = setup();
  expect(watchSnapshot(context.state, scope, null, now)).toMatchObject({ finishedWorkoutIds: [] });
  const finished = structuredClone(workout);
  for (const exercise of finished.exercises)
    for (const set of exercise.sets) {
      set.done = true;
      set.value = exercise.prescription.max;
      set.right = exercise.prescription.side ? exercise.prescription.max : null;
    }
  finished.finishedAt = new Date(now).toISOString();
  finished.restUntil = null;
  replaceWorkout(finished);
  expect(watchSnapshot(context.state, scope, null, now)).toMatchObject({
    finishedWorkoutIds: [workoutId],
    finishedWorkoutTimes: { [workoutId]: now },
  });
  removeWorkout();
  expect(watchSnapshot(context.state, scope, null, now)).toMatchObject({ finishedWorkoutIds: [] });
  expect(watchSnapshot(context.state, scope, null, now)).not.toHaveProperty("finishedWorkoutsTruncated");
  expect(watchSnapshot(context.state, scope, null, now)).not.toHaveProperty("pendingWorkoutIds");
  expect(
    watchSnapshot({ ...context.state, pending: 1, pendingRecordIds: [workoutId] }, scope, null, now),
  ).toMatchObject({ pendingWorkoutIds: [workoutId] });
  expect(watchSnapshot({ ...context.state, ready: false }, scope, null, now)).not.toHaveProperty("finishedWorkoutIds");

  const manyFinished: RecordEntry[] = [
    ...context.state.records,
    ...Array.from({ length: 55 }, (_, index) => {
      const copy = structuredClone(finished);
      copy.finishedAt = new Date(now - index * 60_000).toISOString();
      return {
        id: `015b773b-464e-440f-8337-af9c4003${String(index).padStart(4, "0")}`,
        revision: 1,
        updatedAt: copy.finishedAt,
        data: copy,
      };
    }),
  ];
  const truncated = watchSnapshot({ ...context.state, records: manyFinished }, scope, null, now);
  expect(truncated).toMatchObject({ finishedWorkoutsTruncated: true });
  expect("finishedWorkoutIds" in truncated ? truncated.finishedWorkoutIds : []).toHaveLength(50);
  expect("allFinishedWorkoutIds" in truncated ? truncated.allFinishedWorkoutIds : []).toHaveLength(55);
  const oldestId = "015b773b-464e-440f-8337-af9c40030054";
  expect("allFinishedWorkoutTimes" in truncated ? truncated.allFinishedWorkoutTimes?.[oldestId] : undefined).toBe(
    now - 54 * 60_000,
  );
});

test("a wrist set uses the iPhone rest override without changing the workout prescription", () => {
  const { context, workout, writes } = setup();
  const originalRest = workout.exercises[0]?.prescription.rest ?? 0;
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
  expect(applyWatchCommand(done, { ...context, restOverride: () => 90 })).toBeNull();
  const saved = writes[0];
  if (saved?.kind !== "workout") throw new Error("Expected workout");
  expect(saved.restUntil).toBe(now + 90 * 1000);
  expect(saved.exercises[0]?.prescription.rest).toBe(originalRest);
});

test("a workout that syncs back under a lower-case ID keeps the Watch command identity", () => {
  const { context, workout, writes } = setup();
  const settingsRecord = context.state.records.find(({ id }) => id === settingsId);
  if (!settingsRecord) throw new Error("Missing settings");
  const upper = workoutId.toUpperCase();
  const queued: SyncState = {
    ...context.state,
    records: [settingsRecord, { id: upper, revision: 3, updatedAt: new Date(now).toISOString(), data: workout }],
  };
  const snapshotFor = createWatchSnapshot(scope);
  const before = snapshotFor(queued, null, now);
  const after = snapshotFor(context.state, null, now);
  expect(after.identity).toBe(before.identity);
  const done = request({
    action: "done",
    workoutId: upper,
    revision: 3,
    exerciseIndex: 0,
    setIndex: 0,
    units: "lb",
    weight: 30,
    value: 10,
  });
  expect(
    applyWatchCommand({ ...done, identity: before.identity }, { ...context, identity: after.identity }),
  ).toBeNull();
  expect(writes).toHaveLength(1);
});

test("unrelated queued saves do not rotate the Watch command identity", () => {
  const { context, removeWorkout } = setup();
  removeWorkout();
  const snapshotFor = createWatchSnapshot(scope);
  const first = snapshotFor(context.state, null, now);
  const withPendingMeal = snapshotFor(
    { ...context.state, pending: 1, pendingRecordIds: ["015b773b-464e-440f-8337-af9c40099999"] },
    null,
    now,
  );
  expect(withPendingMeal.identity).toBe(first.identity);
});

test("a delayed watch refresh that reconciles after the native reply deadline still delivers confirmation", async () => {
  let resolveRefresh!: (value: boolean) => void;
  let pending = true;
  let published = 0;
  const replies: Array<{ token: string; message: string | null; fresh: boolean }> = [];

  const task = runWatchRefresh({
    token: "tok-1",
    active: () => true,
    signedIn: () => true,
    refresh: () =>
      new Promise<boolean>((resolve) => {
        resolveRefresh = resolve;
      }),
    publish: () => {
      published += 1;
    },
    isPending: () => pending,
    reply: (token, message, fresh) => {
      replies.push({ token, message, fresh });
    },
  });

  // Simulate the native 3.5s reply deadline expiring before cloud reconciliation completes.
  pending = false;
  resolveRefresh(true);
  await task;

  expect(published).toBe(1);
  expect(replies).toEqual([{ token: "tok-1", message: null, fresh: true }]);

  // A failed delayed reconciliation publishes locally without confirming the expired token.
  replies.length = 0;
  await runWatchRefresh({
    token: "tok-2",
    active: () => true,
    signedIn: () => true,
    refresh: async () => false,
    publish: () => {
      published += 1;
    },
    isPending: () => false,
    reply: (token, message, fresh) => {
      replies.push({ token, message, fresh });
    },
  });
  expect(published).toBe(2);
  expect(replies).toEqual([]);

  // A disposed connection never publishes or confirms a late refresh.
  let active = true;
  const disposed = runWatchRefresh({
    token: "tok-3",
    active: () => active,
    signedIn: () => true,
    refresh: () =>
      new Promise<boolean>((resolve) => {
        resolveRefresh = resolve;
      }),
    publish: () => {
      published += 1;
    },
    isPending: () => false,
    reply: (token, message, fresh) => {
      replies.push({ token, message, fresh });
    },
  });
  active = false;
  resolveRefresh(true);
  await disposed;
  expect(published).toBe(2);
  expect(replies).toEqual([]);
});

test("an account still being set up tells the watch its records have loaded", () => {
  const { context } = setup();
  // Another account signed in: its records loaded, and it has no settings yet.
  const state = { ...context.state, settings: undefined, records: [] };
  const snap = watchSnapshot(state, scope, null, now);
  expect(snap).toEqual({
    version: 1,
    scope,
    title: "Open Fitness on iPhone",
    cloudLoaded: true,
    finishedWorkoutIds: [],
  });
  // Before the records load, it says nothing about them.
  expect(watchSnapshot({ ...state, ready: false }, scope, null, now)).toEqual({
    version: 1,
    scope,
    title: "Open Fitness on iPhone",
  });
});
