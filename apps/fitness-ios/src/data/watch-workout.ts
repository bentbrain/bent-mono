import { runDistanceGoal, speaksOnWatch } from "@bent/fitness-contracts/running";
import {
  addDays,
  completedActivity,
  createWorkout,
  displayLoad,
  loadWording,
  localDate,
  maximumLoadKg,
  multipleSessionsContract,
  regularSessionId,
  settingsId,
  toKg,
} from "@bent/fitness-contracts/domain";
import type { Workout } from "@bent/fitness-contracts/domain";
import { dayKet } from "@bent/fitness-contracts/ket";
import { dayInfo } from "@bent/fitness-contracts/week";
import { z } from "zod";
import { zonedTime } from "../logic/reminders";
import { dayFood } from "../logic/widget";
import { activeWorkout } from "../screens/week/logic";
import { holdEndsAt, holdPhase, phaseTitle } from "../screens/week/workout/hold";
import type { Hold } from "../screens/week/workout/hold";
import { applySetChange, currentExercise, finishChange, sessionProgress } from "../screens/week/workout/session";
import type { SyncEngine, SyncState } from "./sync-engine";

// Swift writes UUIDs in upper case and the server returns them in lower case,
// so IDs from the Watch are compared and saved in lower case.
const watchId = z.uuid().transform((value) => value.toLowerCase());
const workoutKey = {
  workoutId: watchId,
  revision: z.number().int().nonnegative(),
};
const setKey = {
  ...workoutKey,
  exerciseIndex: z.number().int().nonnegative(),
  setIndex: z.number().int().nonnegative(),
};
const commandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), day: z.iso.date(), planRevision: z.number().int().nonnegative() }),
  z.object({
    action: z.literal("done"),
    ...setKey,
    weight: z.number().nonnegative().optional(),
    units: z.enum(["kg", "lb"]),
    value: z.number().positive().max(600),
    right: z.number().positive().max(600).optional(),
  }),
  z.object({ action: z.literal("skip"), ...setKey }),
  z.object({ action: z.literal("skipRest"), ...workoutKey }),
  z.object({ action: z.literal("finish"), ...workoutKey }),
]);
const requestSchema = z.object({
  version: z.literal(1),
  scope: z.uuid(),
  identity: z.uuid(),
  id: watchId,
  command: commandSchema,
});

function currentSet(workout: Workout) {
  const exerciseIndex = currentExercise(workout);
  const exercise = workout.exercises[exerciseIndex];
  if (!exercise) return;
  const setIndex = exercise.sets.findIndex((set) => !set.done && !set.skipped);
  const set = exercise.sets[setIndex];
  if (set) return { exerciseIndex, setIndex, exercise, set };
}

function todayPlan(state: SyncState, now: number) {
  const settings = state.settings;
  if (!settings || !state.ready) return null;
  const day = localDate(settings.timezone, new Date(now));
  const info = dayInfo(settings, completedActivity(state.records), day, day);
  const strength = info.sessions.find(({ plan, state }) => plan.type === "strength" && state !== "done")?.plan;
  const planRevision = state.records.find((record) => record.id === settingsId)?.revision ?? 0;
  return { day, info, strength, planRevision };
}

function holdPhases(hold: Hold) {
  const phases: { title: string; endsAt: number }[] = [];
  let phase = holdPhase(hold, hold.startedAt);
  while (phase.kind !== "done") {
    phases.push({ title: phaseTitle(phase), endsAt: phase.endsAt });
    phase = holdPhase(hold, phase.endsAt);
  }
  return phases;
}

const maxFinishedWorkoutIds = 50;

function finishedWorkouts(records: SyncState["records"]) {
  const sorted = records
    .flatMap((record) =>
      record.data.kind === "workout" && record.data.finishedAt
        ? [{ id: record.id, finishedAt: record.data.finishedAt }]
        : [],
    )
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  const recent = sorted.slice(0, maxFinishedWorkoutIds);
  const ids = recent.map((entry) => entry.id);
  const timesFor = (entries: { id: string; finishedAt: string }[]) =>
    Object.fromEntries(
      entries.flatMap((entry) => {
        const ms = Date.parse(entry.finishedAt);
        return Number.isFinite(ms) ? [[entry.id, ms]] : [];
      }),
    );
  const finishedWorkoutTimes = timesFor(recent);
  const truncated = sorted.length > maxFinishedWorkoutIds;
  const allFinishedWorkoutTimes = truncated ? timesFor(sorted) : {};
  return {
    finishedWorkoutIds: ids,
    ...(Object.keys(finishedWorkoutTimes).length ? { finishedWorkoutTimes } : {}),
    ...(truncated
      ? {
          finishedWorkoutsTruncated: true,
          allFinishedWorkoutIds: sorted.map((entry) => entry.id),
          ...(Object.keys(allFinishedWorkoutTimes).length ? { allFinishedWorkoutTimes } : {}),
        }
      : {}),
  };
}

export function watchSnapshot(
  state: SyncState,
  scope: string,
  hold: Hold | null,
  now: number,
  voiceScope: string | null = null,
) {
  const settings = state.settings;
  const base = {
    version: 1,
    scope,
    ...(voiceScope ? { voiceScope } : {}),
  };
  if (!state.ready) return { ...base, title: "Open Fitness on iPhone" };
  const pendingWorkoutIds = state.pendingRecordIds ?? [];
  // Published once the records load, with or without settings, so the
  // watch can settle a recording from an earlier sign-in while this
  // account is still being set up.
  const readyBase = {
    ...base,
    cloudLoaded: state.loaded,
    ...finishedWorkouts(state.records),
    ...(pendingWorkoutIds.length ? { pendingWorkoutIds } : {}),
  };
  if (!settings) return { ...readyBase, title: "Open Fitness on iPhone" };
  const record = activeWorkout(state.records);
  if (record?.data.kind !== "workout") {
    const plan = todayPlan(state, now);
    if (!plan) return { ...readyBase, title: "Open Fitness on iPhone" };
    const runs = plan.info.sessions.flatMap(({ name, plan: session, state: sessionState }) =>
      session.run && sessionState !== "done"
        ? [
            {
              scope,
              ...(voiceScope ? { voiceScope } : {}),
              day: plan.day,
              expiresAt: zonedTime(addDays(plan.day, 1), 0, settings.timezone),
              run: session.run,
              label: name,
              distanceGoalMetres: runDistanceGoal(session.run),
              ...(speaksOnWatch(settings) ? {} : { watchSpeech: false }),
              ...(state.storedContract >= multipleSessionsContract
                ? { planSessionId: session.id ?? regularSessionId }
                : {}),
            },
          ]
        : [],
    );
    const [running] = runs;
    return {
      ...readyBase,
      title: plan.info.name,
      ...(running ? { running, ...(runs.length > 1 ? { runningOptions: runs } : {}) } : {}),
      ket: dayKet(plan.info.state),
      status: plan.info.state === "done" ? plan.info.status : undefined,
      plan: plan.strength?.routine
        ? {
            day: plan.day,
            planRevision: plan.planRevision,
            exercises: plan.strength.routine.exercises.map((exercise) => exercise.name),
          }
        : undefined,
    };
  }
  const workout = record.data;
  const next = currentSet(workout);
  const progress = sessionProgress(workout);
  const units = settings.units;
  const wording = next ? loadWording(next.exercise.prescription, units) : null;
  return {
    ...readyBase,
    title: workout.name,
    workout: {
      workoutId: record.id,
      revision: record.revision,
      units,
      completed: progress.completed,
      total: progress.total,
      restUntil: workout.restUntil,
      hold: hold ? { exercise: hold.name, phases: holdPhases(hold) } : undefined,
      next: next
        ? {
            exerciseIndex: next.exerciseIndex,
            setIndex: next.setIndex,
            count: next.exercise.sets.length,
            name: next.exercise.prescription.name,
            value: next.set.value,
            side: next.exercise.prescription.side,
            right: next.exercise.prescription.side ? next.set.right : undefined,
            timed: next.exercise.prescription.mode === "seconds",
            weight: wording?.weighed
              ? {
                  label: wording.heading,
                  value: displayLoad(next.set.loadKg, units),
                  maximum: displayLoad(maximumLoadKg, units),
                  step: units === "kg" ? 0.5 : 1,
                }
              : undefined,
          }
        : undefined,
    },
  };
}

/**
 * A replica can replace a queued record with a cloud record at the same
 * revision. Bind wrist actions to the snapshot they show as well as the
 * record revision. A planned workout's prescription can change while
 * its title and exercise names stay the same. Keep the prescription on
 * the iPhone and include it when deciding whether to rotate the identity.
 * The version 1 packet carries the settings revision for older Watch apps.
 * Start uses the identity, so nutrition settings saves keep it valid.
 */
export function createWatchSnapshot(scope: string, uuid = () => crypto.randomUUID(), voiceScope: string | null = null) {
  let last = "";
  let identity = "";
  return (state: SyncState, hold: Hold | null, now: number) => {
    const snapshot = watchSnapshot(state, scope, hold, now, voiceScope);
    const shownPlan = "plan" in snapshot ? snapshot.plan : undefined;
    const visible = Object.fromEntries(
      Object.entries(snapshot).filter(
        ([key]) =>
          ![
            "plan",
            "cloudLoaded",
            "finishedWorkoutIds",
            "finishedWorkoutTimes",
            "finishedWorkoutsTruncated",
            "allFinishedWorkoutIds",
            "allFinishedWorkoutTimes",
            "pendingWorkoutIds",
          ].includes(key),
      ),
    );
    const { settings } = state;
    const plan =
      shownPlan && settings
        ? {
            day: shownPlan.day,
            session: todayPlan(state, now)?.strength,
            timezone: settings.timezone,
            units: settings.units,
            exerciseLinks: settings.exerciseLinks,
            dumbbellsKg: settings.dumbbellsKg,
            kettlebellsKg: settings.kettlebellsKg,
            incrementsKg: settings.incrementsKg,
          }
        : null;
    // A workout ID that changes only in case, once an older build's queued
    // workout syncs, names the same workout.
    const serialized = JSON.stringify([state.editorReset, visible, plan], (key, value: unknown) =>
      key === "workoutId" && typeof value === "string" ? value.toLowerCase() : value,
    );
    if (serialized !== last) {
      last = serialized;
      identity = uuid();
    }
    const result = { ...snapshot, identity };
    if (!state.ready || !settings || "workout" in snapshot) return result;
    const { timezone } = settings;
    const day = localDate(timezone, new Date(now));
    return {
      ...result,
      food: { ...dayFood(settings, state.records, day), end: zonedTime(addDays(day, 1), 0, timezone) },
    };
  };
}

/**
 * Runs a Watch refresh request and notifies the native bridge when cloud
 * reconciliation succeeds even after the initial WatchConnectivity reply timed
 * out, so the bridge can push confirmation to the current Watch session.
 */
export function runWatchRefresh(options: {
  token: string;
  active: () => boolean;
  signedIn: () => boolean;
  refresh: () => Promise<boolean>;
  publish: () => void;
  isPending: (token: string) => boolean;
  reply: (token: string, message: string | null, fresh: boolean) => void;
}) {
  if (!options.signedIn()) {
    options.publish();
    options.reply(options.token, null, true);
    return Promise.resolve();
  }
  return options.refresh().then(
    (reconciled) => {
      if (!options.active() || !options.signedIn()) return;
      options.publish();
      if (options.isPending(options.token) || reconciled) {
        options.reply(options.token, null, reconciled);
      }
    },
    () => {
      if (!options.active() || !options.signedIn()) return;
      options.publish();
      if (options.isPending(options.token)) {
        options.reply(options.token, null, false);
      }
    },
  );
}

const changed = "Workout changed. Check the current set and try again.";

/** Applies one wrist action to the same record and queue the iPhone logger uses. */
export function applyWatchCommand(
  input: unknown,
  {
    state,
    scope,
    identity,
    now,
    hold,
    hasDraft,
    restOverride,
    put,
    latest,
  }: {
    state: SyncState;
    scope: string;
    identity: string;
    now: number;
    hold: Hold | null;
    hasDraft: (id: string) => boolean;
    restOverride?: (id: string) => number | null;
    put: SyncEngine["put"];
    latest: SyncEngine["latest"];
  },
): string | null {
  const request = requestSchema.safeParse(input);
  if (!request.success) return "Update Fitness on both devices and try again.";
  if (request.data.scope !== scope || !state.ready || !state.settings) return "Open Fitness on iPhone.";
  if (request.data.identity !== identity) return changed;
  const { command, id } = request.data;
  const record = activeWorkout(state.records);

  // A workout an older build started on the Watch may still be queued
  // under an upper-case ID, so IDs compare without case and saves keep the
  // stored one.
  const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (command.action === "start") {
    if (record && sameId(record.id, id)) return null;
    const plan = todayPlan(state, now);
    if (!plan?.strength?.routine || plan.day !== command.day || record || latest(id).revision) return changed;
    const workout = createWorkout(
      state.settings,
      plan.strength.routine,
      plan.day,
      plan.strength.intro,
      state.records,
      state.storedContract >= multipleSessionsContract ? (plan.strength.id ?? regularSessionId) : undefined,
    );
    return put(workout, id, 0) ? null : "Open Fitness on iPhone to check the save status.";
  }

  if (!record || !sameId(record.id, command.workoutId)) return changed;
  const current = latest(record.id);
  const workout = current.data;
  if (current.revision !== command.revision || workout?.kind !== "workout" || workout.finishedAt) return changed;
  if (hold)
    return now < holdEndsAt(hold)
      ? "Finish the hold on iPhone first."
      : "Open the workout on iPhone to record the hold.";
  if (hasDraft(record.id)) return "Review the typed values on iPhone first.";

  const { revision } = command;
  const storedId = record.id;
  function save(next: Workout) {
    return put(next, storedId, revision) ? null : "Open Fitness on iPhone to check the save status.";
  }

  const next = currentSet(workout);
  if (command.action === "finish") return next ? changed : save(finishChange(new Date(now))(workout));
  if (command.action === "skipRest")
    return workout.restUntil === null || workout.restUntil <= now ? changed : save({ ...workout, restUntil: null });
  if (
    !next ||
    next.exerciseIndex !== command.exerciseIndex ||
    next.setIndex !== command.setIndex ||
    (workout.restUntil !== null && workout.restUntil > now)
  )
    return changed;
  const options = {
    startRest: command.action === "done",
    now,
    restSeconds: restOverride?.(record.id) ?? null,
  };
  if (command.action === "skip")
    return save(applySetChange(workout, next.exerciseIndex, next.setIndex, { skipped: true }, options));

  const units = state.settings.units;
  const prescription = next.exercise.prescription;
  if (prescription.side !== (command.right !== undefined)) return changed;
  if (
    prescription.mode === "reps" &&
    (!Number.isInteger(command.value) || (command.right !== undefined && !Number.isInteger(command.right)))
  )
    return "Enter whole reps.";
  const weight = command.weight;
  if (command.units !== units || (weight !== undefined && !loadWording(prescription, units).weighed)) return changed;
  const loadKg =
    weight === undefined || weight === displayLoad(next.set.loadKg, units)
      ? next.set.loadKg
      : weight === displayLoad(maximumLoadKg, units)
        ? maximumLoadKg
        : toKg(weight, units);
  if (loadKg > maximumLoadKg) return "Choose a lower weight.";
  return save(
    applySetChange(
      workout,
      next.exerciseIndex,
      next.setIndex,
      {
        loadKg,
        value: command.value,
        right: command.right ?? null,
        done: true,
      },
      options,
    ),
  );
}
