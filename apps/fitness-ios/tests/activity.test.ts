import { expect, test } from "bun:test";
import { createWorkout, defaultSettings } from "@bent/fitness-contracts/domain";
import type { Entity, RecordEntry, Settings } from "@bent/fitness-contracts/domain";
import {
  activityContent,
  activitySync,
  bannerGivesCue,
  noteRestReplaced,
  serialActivities,
} from "../src/screens/week/workout/activity";
import type { ActivityControls } from "../src/screens/week/workout/activity";
import type { Hold } from "../src/screens/week/workout/hold";
import { applyWatchCommand } from "../src/data/watch-workout";
import type { SyncState } from "../src/data/sync-engine";
import { activeWorkout } from "../src/screens/week/logic";

const scope = "015b773b-464e-440f-8337-af9c40020001";
const workoutId = "015b773b-464e-440f-8337-af9c40020002";
const identity = "015b773b-464e-440f-8337-af9c40020004";
const day = "2026-01-05";
const now = Date.parse(`${day}T10:09:00.000Z`);

/** A synthetic account with today's strength workout in progress, changed only by Watch commands. */
function account() {
  const settings: Settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  settings.dayPlans = { [day]: { type: "strength", routine } };
  const workout = createWorkout(settings, routine, day, false, []);
  let records: RecordEntry[] = [{ id: workoutId, revision: 3, updatedAt: new Date(now).toISOString(), data: workout }];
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
  let requests = 0;
  const watch = (command: object) =>
    applyWatchCommand(
      { version: 1, id: `015b773b-464e-440f-8337-af9c4003000${requests++}`, scope, identity, command },
      {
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
          records = [{ id, revision: revision + 1, updatedAt: new Date(now).toISOString(), data }];
          return true;
        },
      },
    );
  // What the account-level hook passes on, as it does with the logger closed.
  const content = (at = now) => {
    const active = activeWorkout(records);
    return active?.data.kind === "workout" ? activityContent(active.id, active.data, null, settings.units, at) : null;
  };
  return { watch, content, revision: () => records[0]?.revision ?? 0, discard: () => (records = []) };
}

function controls(showFails = false) {
  const calls: string[] = [];
  const alertWorkouts: string[] = [];
  /** The cancelled end each schedule passes, relative to `now`. */
  const alertCancels: number[][] = [];
  const native: ActivityControls = {
    show: (content) => {
      calls.push(`show ${content.state.phase} ${content.state.detail}`);
      return showFails ? Promise.reject(new Error("The app is in the background.")) : Promise.resolve();
    },
    end: (id) => {
      calls.push(`end ${id}`);
      return Promise.resolve();
    },
    scheduleAlert: (title, _body, at, id, cancelled) => {
      calls.push(`alert ${title} ${at - now}`);
      alertWorkouts.push(id);
      alertCancels.push(cancelled.map((value) => value - now));
    },
    cancelAlert: () => void calls.push("cancel"),
    resetAlerts: (id, cancelled) =>
      void calls.push(`reset ${id}${cancelled.map((value) => ` cancelling ${value - now}`).join("")}`),
  };
  return { native, calls, alertWorkouts, alertCancels };
}

test("Done and Skip rest on the Watch, then a removed workout, update the Live Activity and rest alert with the logger closed", () => {
  const { watch, content, revision, discard } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  sync(content());
  // The first update also cancels any timer alert an earlier run left still to come.
  expect(calls).toEqual(["show lift Set 1 of 3 · 8–12 reps", `reset ${workoutId}`]);

  calls.length = 0;
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  sync(content());
  expect(calls[0]).toStartWith("show rest Set 2 of 3");
  expect(calls[1]).toMatch(/^alert Rest done \d+$/);

  // The same content again changes nothing.
  calls.length = 0;
  sync(content());
  expect(calls).toEqual([]);

  expect(watch({ action: "skipRest", workoutId, revision: revision() })).toBeNull();
  sync(content());
  // Skipping cancels the alert still to come and keeps any this workout has shown.
  expect(calls[0]).toBe("show lift Set 2 of 3 · 8–12 reps");
  expect(calls[1]).toMatch(new RegExp(`^reset ${workoutId} cancelling \\d+$`));
  expect(calls).toHaveLength(2);

  calls.length = 0;
  discard();
  sync(content());
  // Ending the workout also removes any alert it showed.
  expect(calls).toEqual([`end ${workoutId}`, "cancel"]);
});

test("a Live Activity that couldn't start is started again with the next content", async () => {
  const { content } = account();
  const failing = controls(true);
  const sync = activitySync(failing.native);
  sync(content());
  await Promise.resolve();
  await Promise.resolve();
  sync(content());
  expect(failing.calls.filter((call) => call.startsWith("show"))).toHaveLength(2);
});

test("a rest that runs out keeps its alert; one skipped before its end cancels it", () => {
  const { watch, content, revision } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  const resting = content();
  if (!resting?.alert) throw new Error("Expected a rest");
  const lift = { ...resting.state, phase: "lift" as const, timerEnd: null };
  // The workout keeps the deadline of a rest that ran out.
  const afterRest = { ...resting, state: lift, alert: null };
  sync(resting);
  calls.length = 0;
  // Just after the deadline the content moves on, and the alert is left to go off.
  sync(afterRest);
  expect(calls).toEqual([`show lift ${resting.state.detail}`]);
  // A rest skipped before its end cancels its alert, along with one whose
  // time has come since: the skip reached the phone just after the deadline.
  const again = activitySync(native);
  again(resting);
  calls.length = 0;
  again({ ...afterRest, timers: { ...afterRest.timers, rest: null } });
  expect(calls).toEqual([
    `show lift ${resting.state.detail}`,
    `reset ${workoutId} cancelling ${resting.alert.at - now}`,
  ]);
});

test("a rest skipped on the Watch just before its end cancels the alert when the phone hears after the end", () => {
  const { watch, content, revision } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  const resting = content();
  if (!resting?.alert) throw new Error("Expected a rest");
  sync(resting);
  expect(watch({ action: "skipRest", workoutId, revision: revision() })).toBeNull();
  // The phone works out the content 10 ms after the rest would have ended.
  const late = content(resting.alert.at + 10);
  expect(late?.timers.rest).toBeNull();
  calls.length = 0;
  sync(late);
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([
    `reset ${workoutId} cancelling ${resting.alert.at - now}`,
  ]);
});

test("an alert that went off stays through the next rest and goes once the workout ends", () => {
  const { watch, content, revision } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  const first = content();
  if (!first?.alert) throw new Error("Expected a rest");
  sync(first);
  // The first rest runs out, and its alert goes off.
  const lifting = { ...first, state: { ...first.state, phase: "lift" as const, timerEnd: null }, alert: null };
  sync(lifting);
  calls.length = 0;
  // The next set's Done starts another rest: only its alert is scheduled,
  // which keeps the one shown for this workout.
  const at = first.alert.at + 180_000;
  sync({ ...first, alert: { ...first.alert, at }, timers: { ...first.timers, rest: at } });
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([`alert ${first.alert.title} ${at - now}`]);
  // Skipping that rest keeps the shown one too.
  calls.length = 0;
  sync({ ...lifting, timers: { ...lifting.timers, rest: null } });
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([`reset ${workoutId} cancelling ${at - now}`]);
  calls.length = 0;
  sync(null);
  expect(calls).toEqual([`end ${workoutId}`, "cancel"]);
});

test("a rest alert that went off goes once its workout is finished on the Watch", () => {
  const { watch, content, revision } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  const resting = content();
  if (!resting?.alert) throw new Error("Expected a rest");
  const afterRest = { ...resting, state: { ...resting.state, phase: "lift" as const, timerEnd: null }, alert: null };
  sync(resting);
  sync(afterRest);
  calls.length = 0;
  // Finish workout on the Watch: the workout is no longer in progress.
  sync(null);
  expect(calls).toEqual([`end ${workoutId}`, "cancel"]);
});

test("after a relaunch, only an alert shown for the workout in progress stays, until the workout ends", () => {
  const { content } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  sync(content());
  // Alerts still to come, and ones shown for other workouts, are removed.
  expect(calls).toContain(`reset ${workoutId}`);
  expect(calls).not.toContain("cancel");
  calls.length = 0;
  sync(null);
  expect(calls).toEqual([`end ${workoutId}`, "cancel"]);
});

test("a hold that ended unrecorded shows Hold done, retries a failed update and keeps its alert", async () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = createWorkout(settings, routine, day, false, []);
  const hold: Hold = { exerciseIndex: 0, setIndex: 0, name: "Plank", startedAt: now, seconds: 30, right: null };
  const holding = activityContent(workoutId, workout, hold, settings.units, now + 10_000);
  const done = activityContent(workoutId, workout, hold, settings.units, now + 60_000);
  if (!holding || !done) throw new Error("Expected a workout in progress");
  expect(done.state).toMatchObject({ phase: "hold", title: "Hold done", timerEnd: now + 35_000 });
  expect(done.alert).toEqual(holding.alert);
  const { native, calls } = controls(true);
  const sync = activitySync(native);
  sync(holding);
  await Promise.resolve();
  await Promise.resolve();
  calls.length = 0;
  // The app returns after the hold: the activity is shown again and the
  // alert that already went off is left alone.
  sync(done);
  expect(calls).toEqual([`show hold ${done.state.detail}`]);
  // Recording the hold after its end leaves the alert alone.
  const ended = { end: now + 35_000, ranOut: true };
  const recorded = activityContent(workoutId, workout, null, settings.units, now + 70_000, ended);
  calls.length = 0;
  sync(recorded);
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([]);
});

test("a hold recorded before its end cancels its alert", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = createWorkout(settings, routine, day, false, []);
  const hold: Hold = { exerciseIndex: 0, setIndex: 0, name: "Plank", startedAt: now, seconds: 30, right: null };
  const { native, calls } = controls();
  const sync = activitySync(native);
  sync(activityContent(workoutId, workout, hold, settings.units, now + 10_000));
  calls.length = 0;
  // Stopped early: the hold is recorded before it ends, and the phone works
  // out the content just after that end.
  const stopped = { end: now + 35_000, ranOut: false };
  sync(activityContent(workoutId, workout, null, settings.units, now + 35_010, stopped));
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([`reset ${workoutId} cancelling 35000`]);
});

test("a hold that ran out keeps its alert when its set is handled elsewhere before Hold done shows", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = createWorkout(settings, routine, day, false, []);
  const hold: Hold = { exerciseIndex: 0, setIndex: 0, name: "Plank", startedAt: now, seconds: 30, right: null };
  const { native, calls } = controls();
  const sync = activitySync(native);
  sync(activityContent(workoutId, workout, hold, settings.units, now + 10_000));
  calls.length = 0;
  // The set is skipped on the website just after the hold's end, so the
  // phone forgets the hold, as run out, without showing Hold done first.
  const ranOut = { end: now + 35_000, ranOut: true };
  sync(activityContent(workoutId, workout, null, settings.units, now + 35_010, ranOut));
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([]);
});

test("a hold started just before a rest's end cancels the rest alert as it schedules its own", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = { ...createWorkout(settings, routine, day, false, []), restUntil: now + 60_000 };
  const { native, calls, alertCancels } = controls();
  const sync = activitySync(native);
  sync(activityContent(workoutId, workout, null, settings.units, now));
  // Starting the hold 10 ms before the rest's end clears the rest; the phone
  // works out the content 10 ms after that end.
  const hold: Hold = {
    exerciseIndex: 0,
    setIndex: 0,
    name: "Plank",
    startedAt: now + 59_990,
    seconds: 30,
    right: null,
  };
  calls.length = 0;
  sync(activityContent(workoutId, { ...workout, restUntil: null }, hold, settings.units, now + 60_010));
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual(["alert Hold done 94990"]);
  // The first schedule is the rest itself; the hold's cancels the rest.
  expect(alertCancels).toEqual([[], [60_000]]);
});

test("cancelling a hold leaves the alert of a rest that ran out before it", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = { ...createWorkout(settings, routine, day, false, []), restUntil: now + 60_000 };
  const { native, calls, alertCancels } = controls();
  const sync = activitySync(native);
  sync(activityContent(workoutId, workout, null, settings.units, now));
  // The rest runs out, then a hold starts and is stopped before its end.
  sync(activityContent(workoutId, workout, null, settings.units, now + 60_010));
  const hold: Hold = {
    exerciseIndex: 0,
    setIndex: 0,
    name: "Plank",
    startedAt: now + 60_020,
    seconds: 30,
    right: null,
  };
  sync(activityContent(workoutId, workout, hold, settings.units, now + 60_020));
  calls.length = 0;
  const stopped = { end: now + 95_020, ranOut: false };
  sync(activityContent(workoutId, workout, null, settings.units, now + 70_000, stopped));
  // Only the hold's alert is cancelled; the rest's stays to go off.
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([`reset ${workoutId} cancelling 95020`]);
  expect(alertCancels).toEqual([[], []]);
});

test("a hold started just after a rest's end keeps the rest alert, even before the phone saw the rest end", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = { ...createWorkout(settings, routine, day, false, []), restUntil: now + 60_000 };
  const { native, calls, alertCancels } = controls();
  const sync = activitySync(native, () => now + 60_020);
  sync(activityContent(workoutId, workout, null, settings.units, now));
  // The hold starts 10 ms after the rest's end, which leaves the rest's
  // deadline, while the account's clock still reads a moment before it.
  const hold: Hold = {
    exerciseIndex: 0,
    setIndex: 0,
    name: "Plank",
    startedAt: now + 60_010,
    seconds: 30,
    right: null,
  };
  calls.length = 0;
  sync(activityContent(workoutId, workout, hold, settings.units, now + 59_000));
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual(["alert Hold done 95010"]);
  expect(alertCancels).toEqual([[], []]);
});

test("Done for the next set after a rest's end keeps the rest alert; one before its end cancels it", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = { ...createWorkout(settings, routine, day, false, []), restUntil: now + 60_000 };
  const nextRest = { ...workout, restUntil: now + 150_000 };
  // The Watch accepts Done only once the rest has ended; the phone hears of it after that.
  const late = controls();
  const watchDone = activitySync(late.native, () => now + 60_010);
  watchDone(activityContent(workoutId, workout, null, settings.units, now));
  watchDone(activityContent(workoutId, nextRest, null, settings.units, now + 60_010));
  expect(late.alertCancels).toEqual([[], []]);
  // Done in the logger while the rest runs ends that rest early.
  const early = controls();
  const loggerDone = activitySync(early.native, () => now + 30_000);
  loggerDone(activityContent(workoutId, workout, null, settings.units, now));
  loggerDone(activityContent(workoutId, nextRest, null, settings.units, now + 30_000));
  expect(early.alertCancels).toEqual([[], [60_000]]);
});

test("a rest the phone saw run out, then skipped on another device, removes its alert", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = { ...createWorkout(settings, routine, day, false, []), restUntil: now + 60_000 };
  const { native, calls, alertCancels } = controls();
  const sync = activitySync(native);
  sync(activityContent(workoutId, workout, null, settings.units, now));
  sync(activityContent(workoutId, workout, null, settings.units, now + 60_010));
  calls.length = 0;
  // The website's Skip rest, made while it showed the rest running, arrives.
  const skipped = { ...workout, restUntil: null };
  sync(activityContent(workoutId, skipped, null, settings.units, now + 60_500));
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([`reset ${workoutId} cancelling 60000`]);
  // While a hold runs, its own alert is kept as the skipped rest's goes.
  const again = controls();
  const holding = activitySync(again.native);
  holding(activityContent(workoutId, workout, null, settings.units, now));
  const hold: Hold = {
    exerciseIndex: 0,
    setIndex: 0,
    name: "Plank",
    startedAt: now + 60_100,
    seconds: 30,
    right: null,
  };
  holding(activityContent(workoutId, workout, hold, settings.units, now + 60_100));
  holding(activityContent(workoutId, skipped, hold, settings.units, now + 61_000));
  expect(again.calls.filter((call) => call.startsWith("alert") || call.startsWith("reset"))).toEqual([
    "alert Rest done 60000",
    "alert Hold done 95100",
    "alert Hold done 95100",
  ]);
  expect(again.alertCancels).toEqual([[], [], [60_000]]);
  expect(alertCancels).toEqual([[]]);
});

test("moving from a finished workout to another resting one replaces the rest alert without cancelling it", () => {
  const { watch, content, revision } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  const resting = content();
  if (!resting?.alert) throw new Error("Expected a rest");
  sync(resting);
  calls.length = 0;
  const other = "015b773b-464e-440f-8337-af9c40020009";
  sync({ ...resting, workoutId: other, alert: { ...resting.alert, at: resting.alert.at + 30_000 } });
  expect(calls).toEqual([
    `show rest ${resting.state.detail}`,
    "alert Rest done " + String(resting.alert.at + 30_000 - now),
  ]);
});

test("the same alert for another workout is scheduled for that workout", () => {
  const { watch, content, revision } = account();
  const { native, calls, alertWorkouts } = controls();
  const sync = activitySync(native);
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  const resting = content();
  if (!resting?.alert) throw new Error("Expected a rest");
  sync(resting);
  calls.length = 0;
  const other = "015b773b-464e-440f-8337-af9c40020009";
  sync({ ...resting, workoutId: other });
  expect(calls).toContain("alert Rest done " + String(resting.alert.at - now));
  expect(alertWorkouts).toEqual([workoutId, other]);
});

test("an end asked for while a show waits on ActivityKit runs after it, so the activity stays ended", async () => {
  const order: string[] = [];
  let finishShow: () => void = () => undefined;
  const serial = serialActivities({
    show: () =>
      new Promise<void>((resolve) => {
        order.push("show started");
        finishShow = () => {
          order.push("show finished");
          resolve();
        };
      }),
    end: async (id) => void order.push(`end ${id}`),
  });
  const { content } = account();
  const shown = content();
  if (!shown) throw new Error("Expected a workout in progress");
  const showing = serial.show(shown);
  const ending = serial.end(null);
  await Promise.resolve();
  expect(order).toEqual(["show started"]);
  finishShow();
  await Promise.all([showing, ending]);
  expect(order).toEqual(["show started", "show finished", "end null"]);
});

test("a workout whose ID comes back in lower case keeps its alert", () => {
  const { watch, content, revision } = account();
  const { native, calls } = controls();
  const sync = activitySync(native);
  expect(
    watch({
      action: "done",
      workoutId,
      revision: revision(),
      exerciseIndex: 0,
      setIndex: 0,
      units: "kg",
      weight: 0,
      value: 10,
    }),
  ).toBeNull();
  const resting = content();
  if (!resting?.alert) throw new Error("Expected a rest");
  // A workout an older build started on the Watch shows under an upper-case ID first.
  sync({ ...resting, workoutId: workoutId.toUpperCase() });
  calls.length = 0;
  sync(resting);
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([]);
  // Its rest ending with the workout still open leaves the alert alone too.
  sync({ ...resting, alert: null, state: { ...resting.state, phase: "lift", timerEnd: null } });
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([]);
});

test("Done in the logger just before a rest's end removes the rest alert when the update comes after it", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = { ...createWorkout(settings, routine, day, false, []), restUntil: now + 60_000 };
  const { native, alertCancels } = controls();
  const sync = activitySync(native, () => now + 60_010);
  sync(activityContent(workoutId, workout, null, settings.units, now));
  // Done is saved 10 ms before the rest's end; the update runs 10 ms after it.
  noteRestReplaced(workout.restUntil, now + 59_990);
  const nextRest = { ...workout, restUntil: now + 149_990 };
  sync(activityContent(workoutId, nextRest, null, settings.units, now + 60_010));
  expect(alertCancels).toEqual([[], [60_000]]);
});

test("after a relaunch with a rest already run out, a skip from another device removes its alert", () => {
  const settings = defaultSettings(day, "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Missing routine");
  const workout = { ...createWorkout(settings, routine, day, false, []), restUntil: now + 60_000 };
  const { native, calls } = controls();
  const sync = activitySync(native);
  // The cached record still holds the rest's deadline, which has passed.
  sync(activityContent(workoutId, workout, null, settings.units, now + 70_000));
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([`reset ${workoutId}`]);
  calls.length = 0;
  // The cloud record, with the rest skipped elsewhere, arrives.
  sync(activityContent(workoutId, { ...workout, restUntil: null }, null, settings.units, now + 71_000));
  expect(calls.filter((call) => !call.startsWith("show"))).toEqual([`reset ${workoutId} cancelling 60000`]);
});

test("a tab switch around a timer's end leaves one cue, whichever of iOS and the logger handles it first", () => {
  // What iOS has shown as a banner while the app is open, and the logger's cue.
  const banners = new Set<string>();
  const present = (loggerOnScreen: boolean) => {
    if (!loggerOnScreen) banners.add("end");
  };
  const loggerCues = (onScreen: boolean) => !bannerGivesCue(onScreen, true, banners.has("end"));

  // iOS first, with the logger on screen: no banner. The logger, now behind
  // another tab, still gives the cue.
  present(true);
  expect(loggerCues(false)).toBe(true);

  // The logger first, behind another tab, before iOS decides: it gives the
  // cue. Back on the logger, iOS then shows no banner.
  banners.clear();
  expect(loggerCues(false)).toBe(true);
  present(true);
  expect(banners.size).toBe(0);

  // iOS first, with the logger behind another tab: the banner gives the cue.
  banners.clear();
  present(false);
  expect(loggerCues(false)).toBe(false);
  // Without banners allowed, the logger gives it.
  expect(bannerGivesCue(false, false, true)).toBe(false);
});
