import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { RecordEntry, Settings } from "@bent/fitness-contracts/domain";
import { WorkoutActivity } from "../../../../modules/workout-activity";
import { activeWorkout } from "../logic";
import { activityContent, activitySync, serialActivities } from "./activity";
import { holdSetOpen } from "./hold";
import { clearHolds, endedHold, forgetHold, subscribeToHolds, workoutHold } from "./HoldTimer";

const ignore = () => undefined;

/** Every start, update and end of the workout Live Activity, one at a time. */
const activities = WorkoutActivity ? serialActivities(WorkoutActivity) : null;

/**
 * Keeps the Live Activity and timer alert in step with the workout in
 * progress while the account is open, wherever its sets are handled: in the
 * logger, on the Apple Watch or on another device. Finishing or discarding
 * the workout ends them, and so does the end of the sign-in. Activities for
 * workouts that are no longer in progress, such as ones finished on another
 * device, end once the records have loaded.
 */
export function useWorkoutActivity({
  records,
  ready,
  loaded,
  units,
}: {
  records: RecordEntry[];
  ready: boolean;
  loaded: boolean;
  units: Settings["units"] | undefined;
}) {
  const active = ready ? activeWorkout(records) : undefined;
  const workoutId = active?.id ?? null;
  const stored = useSyncExternalStore(subscribeToHolds, () => (workoutId ? workoutHold(workoutId) : null));
  const ended = useSyncExternalStore(subscribeToHolds, () => (workoutId ? endedHold(workoutId) : null));
  // A set handled elsewhere since its hold started keeps that result.
  const hold = stored && active?.data.kind === "workout" && holdSetOpen(active.data, stored) ? stored : null;
  // Until that hold is forgotten, with whether it ran out, its alert waits.
  const forgetting = stored !== null && hold === null;
  useEffect(() => {
    if (stored && !hold && workoutId) forgetHold(workoutId);
  }, [stored, hold, workoutId]);
  // Content changes at the end of each rest and hold phase, so the clock
  // moves to each of those moments and when the app returns. The activity
  // goes stale only at the end of a whole hold, which can be later.
  const [now, setNow] = useState(() => Date.now());
  const content =
    active && active.data.kind === "workout" && units
      ? activityContent(active.id, active.data, hold, units, now, ended)
      : null;
  const boundary = content?.state.timerEnd ?? null;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setNow(Date.now());
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (boundary === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, boundary - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [boundary]);
  useEffect(() => {
    // A new rest, hold or set changes the content without moving the clock.
    setNow(Date.now());
  }, [active?.data, hold]);

  const sync = useMemo(() => {
    const native = WorkoutActivity;
    if (!native || !activities) return null;
    return activitySync({
      show: activities.show,
      end: activities.end,
      scheduleAlert: (title, body, at, workoutId, cancelled) =>
        native.scheduleAlert(title, body, at, workoutId, cancelled),
      cancelAlert: () => native.cancelAlert(),
      resetAlerts: (workoutId, cancelled) => native.resetAlerts(workoutId, cancelled),
    });
  }, []);
  useEffect(() => {
    // Until the account's records are read, the workout in progress isn't known.
    if (ready && !forgetting) sync?.(content);
  });
  useEndFinishedActivities(records, loaded);
}

let loggers = 0;

/**
 * Tells iOS while the workout logger is on screen. It gives its own haptic
 * when a rest or hold ends, so the timer alert shows in the app only on
 * other screens.
 */
export function useLoggerShowing(showing: boolean) {
  useEffect(() => {
    if (!showing || !WorkoutActivity) return;
    const native = WorkoutActivity;
    if (loggers++ === 0) native.setLoggerShowing(true);
    return () => {
      if (--loggers === 0) native.setLoggerShowing(false);
    };
  }, [showing]);
}

/**
 * Whether a timer alert can show as a banner while the app is open. It's
 * read again when `again` changes and each time the app comes to the
 * foreground, as after the permission prompt; false until it's known.
 */
export function useTimerBanners(again: unknown) {
  const [shows, setShows] = useState(false);
  useEffect(() => {
    if (!WorkoutActivity) return;
    const native = WorkoutActivity;
    let current = true;
    const read = () =>
      void native.bannersShow().then((value) => {
        if (current) setShows(value);
      }, ignore);
    read();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") read();
    });
    return () => {
      current = false;
      subscription.remove();
    };
  }, [again]);
  return shows;
}

/** Whether iOS showed the timer alert for this workout and time as a banner while the app was open. */
export function alertShownAsBanner(workoutId: string, at: number) {
  try {
    return WorkoutActivity?.alertShownAsBanner(workoutId, at) ?? false;
  } catch {
    return false;
  }
}

/** Ends the Live Activity and timer alert, for finishing or discarding a workout. */
export function endWorkoutActivity(workoutId: string) {
  if (!WorkoutActivity || !activities) return;
  WorkoutActivity.cancelAlert();
  void activities.end(workoutId).catch(ignore);
}

/**
 * Ends every workout Live Activity and the timer alert, and forgets holds in
 * progress, for when the account's session ends.
 */
export function endAllWorkoutActivities() {
  clearHolds();
  if (!WorkoutActivity || !activities) return;
  WorkoutActivity.cancelAlert();
  void activities.end(null).catch(ignore);
}

/**
 * Ends Live Activities for workouts that are no longer in progress, for
 * example ones finished or discarded on another device.
 */
function useEndFinishedActivities(records: RecordEntry[], loaded: boolean) {
  useEffect(() => {
    if (!WorkoutActivity || !activities || !loaded) return;
    // IDs compare without case, as a workout started on the Watch can come
    // back from Fitness in lower case.
    const open = new Set(
      records.flatMap((record) =>
        record.data.kind === "workout" && !record.data.finishedAt ? [record.id.toLowerCase()] : [],
      ),
    );
    let showing: string[];
    try {
      showing = WorkoutActivity.showing();
    } catch {
      return;
    }
    // The timer alert follows the workout in progress, in `activitySync`.
    const finished = showing.filter((id) => !open.has(id.toLowerCase()));
    for (const id of finished) void activities.end(id).catch(ignore);
  }, [records, loaded]);
}
