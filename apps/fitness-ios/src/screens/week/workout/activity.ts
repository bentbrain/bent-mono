import { loadAmount, loadWording } from "@bent/fitness-contracts/domain";
import type { Settings, Workout } from "@bent/fitness-contracts/domain";
import { holdEndsAt, holdPhase, phaseTitle } from "./hold";
import type { Hold, HoldEnd } from "./hold";
import { currentExercise, sessionProgress } from "./session";

/*
 * What the workout Live Activity shows. The Lock Screen and Dynamic Island
 * count the timers down themselves, so the app updates the activity only
 * when the content below changes: a set is handled, or a rest or hold starts,
 * moves to its next phase or ends.
 */

type ActivityPhase = "lift" | "rest" | "ready" | "hold";

/** The changing part of the activity. Times are epoch milliseconds. */
type ActivityState = {
  phase: ActivityPhase;
  /** "Rest", "Get ready", "Hold left" and so on, or the exercise for a lift. */
  title: string;
  /** The exercise, or the set to do next during a rest. */
  exercise: string;
  /** "Set 2 of 3 · 12 kg × 8–12 reps" */
  detail: string;
  /** Shown once a rest or hold has ended without the app updating it. */
  doneTitle: string;
  doneDetail: string;
  completed: number;
  total: number;
  /** The current phase's countdown. */
  timerStart: number | null;
  timerEnd: number | null;
  /**
   * When a whole hold ends, after its get-ready and switch phases. The
   * activity shows it beside the phase countdown, so it stays right while
   * the app is suspended and can't move the activity to the next phase.
   */
  finalEnd: number | null;
};

export type ActivityContent = {
  workoutId: string;
  workoutName: string;
  startedAt: number;
  state: ActivityState;
  /** When the content goes out of date: the end of the running rest or of the whole hold. */
  staleAt: number | null;
  /** A local notification for the end of the running rest or hold. */
  alert: { at: number; title: string; body: string } | null;
  /** What the workout records about its timers, to tell one that ran out from one ended early. */
  timers: Timers;
};

type Timers = {
  /** The rest's deadline. It stays once the rest runs out; a skip clears it while the rest runs. */
  rest: number | null;
  /** The hold in progress: when it started, its end and whether that has passed. */
  hold: { start: number; end: number; done: boolean } | null;
  /** How the workout's last hold ended. */
  ended: HoldEnd | null;
};

type Units = Settings["units"];

/** The next set to do: its exercise index, set index, name and target. */
function nextSet(workout: Workout, units: Units) {
  const ei = currentExercise(workout);
  const exercise = workout.exercises[ei];
  if (!exercise) return undefined;
  const si = exercise.sets.findIndex((set) => !set.done && !set.skipped);
  const set = exercise.sets[si];
  if (!set) return undefined;
  const p = exercise.prescription;
  const each = p.side ? " each side" : "";
  const target =
    p.mode === "seconds"
      ? `${set.value} s hold${each}`
      : `${set.loadKg > 0 && loadWording(p, units).weighed ? `${loadAmount(set.loadKg, p, units)} × ` : ""}${p.min === p.max ? p.min : `${p.min}–${p.max}`} reps${each}`;
  return { ei, si, name: p.name, detail: `Set ${si + 1} of ${exercise.sets.length} · ${target}` };
}

/** The Live Activity for a workout in progress, or null once it is finished. */
export function activityContent(
  workoutId: string,
  workout: Workout,
  hold: Hold | null,
  units: Units,
  now: number,
  ended: HoldEnd | null = null,
): ActivityContent | null {
  if (workout.finishedAt) return null;
  const progress = sessionProgress(workout);
  const next = nextSet(workout, units);
  const base = {
    exercise: next?.name ?? "Every set is handled",
    detail: next?.detail ?? "Finish the workout in bent Fitness.",
    completed: progress.completed + progress.skipped,
    total: progress.total,
  };
  const phase = hold ? holdPhase(hold, now) : null;
  const timers: Timers = {
    rest: workout.restUntil,
    hold: hold ? { start: hold.startedAt, end: holdEndsAt(hold), done: phase?.kind === "done" } : null,
    ended,
  };
  const content = (state: ActivityState, alert: ActivityContent["alert"]): ActivityContent => ({
    workoutId,
    workoutName: workout.name,
    startedAt: Date.parse(workout.startedAt),
    state,
    staleAt: state.finalEnd ?? state.timerEnd,
    alert,
    timers,
  });

  if (hold && phase) {
    const exercise = workout.exercises[hold.exerciseIndex];
    const end = holdEndsAt(hold);
    // A hold that ended unrecorded shows "Hold done" until the logger
    // records it. Its alert stays as it was, so the one already shown stays.
    const done = phase.kind === "done";
    const holding = phase.kind === "hold";
    return content(
      {
        ...base,
        phase: holding || done ? "hold" : "ready",
        title: phaseTitle(phase),
        exercise: hold.name,
        detail: `Set ${hold.setIndex + 1} of ${exercise?.sets.length ?? hold.setIndex + 1} · ${
          hold.right === null ? `${hold.seconds} s` : `${hold.seconds} s left, ${hold.right} s right`
        }`,
        doneTitle: "Hold done",
        doneDetail: `${hold.name}, set ${hold.setIndex + 1}. Open the workout to record it.`,
        timerStart: done ? end : holding ? phase.startedAt : now,
        timerEnd: done ? end : phase.endsAt,
        finalEnd: end,
      },
      // The logger can record the hold before this shows, so it doesn't ask for that.
      { at: end, title: "Hold done", body: `${hold.name}, set ${hold.setIndex + 1}.` },
    );
  }

  if (workout.restUntil !== null && workout.restUntil > now) {
    const nextText = next ? `Next: ${next.name}` : "Every set is handled.";
    return content(
      {
        ...base,
        phase: "rest",
        title: "Rest",
        exercise: next ? `Next: ${next.name}` : base.exercise,
        doneTitle: "Rest done",
        doneDetail: next ? `${nextText} · ${next.detail}` : nextText,
        timerStart: Math.min(now, workout.restUntil),
        timerEnd: workout.restUntil,
        finalEnd: null,
      },
      { at: workout.restUntil, title: "Rest done", body: next ? `${nextText}, set ${next.si + 1}.` : nextText },
    );
  }

  return content(
    {
      ...base,
      phase: "lift",
      title: base.exercise,
      doneTitle: "",
      doneDetail: "",
      timerStart: null,
      timerEnd: null,
      finalEnd: null,
    },
    null,
  );
}

/**
 * Whether two contents differ in anything the activity shows. A countdown
 * started at another moment for the same deadline shows the same thing.
 */
export function sameActivity(a: ActivityContent | null, b: ActivityContent | null) {
  if (!a || !b) return a === b;
  const shown = (value: ActivityContent) => ({ ...value, state: { ...value.state, timerStart: null }, timers: null });
  return JSON.stringify(shown(a)) === JSON.stringify(shown(b));
}

/** The parts of the native Live Activity module that `activitySync` drives. */
export type ActivityControls = {
  show(content: Omit<ActivityContent, "alert" | "timers">): Promise<void>;
  end(workoutId: string | null): Promise<void>;
  /**
   * Replaces the pending alert, keeping it if it's the same. `cancelled` lists
   * the ends of rests and holds ended before their time, whose alerts go even
   * if their time has come or they've shown.
   */
  scheduleAlert(title: string, body: string, at: number, workoutId: string, cancelled: number[]): void;
  cancelAlert(): void;
  /**
   * Cancels alerts still to come and removes ones shown for other workouts.
   * Alerts of this workout whose time has come stay, apart from the ones for
   * `cancelled`.
   */
  resetAlerts(workoutId: string, cancelled: number[]): void;
};

const ignore = () => undefined;

/**
 * Whether the logger leaves the cue at the end of a rest or hold to its timer
 * alert: only behind another tab, with banners allowed, once iOS has shown
 * that alert as a banner. Until iOS has, the logger gives the cue, so a tab
 * switch around the end can't silence both.
 */
export function bannerGivesCue(focused: boolean, banners: boolean, shownAsBanner: boolean) {
  return !focused && banners && shownAsBanner;
}

/** The rest or hold behind the last alert, by its end. */
type Timer = { at: number; rest: boolean };

/** Rest deadlines a new rest replaced on this iPhone before they came. */
const replacedEarly = new Set<number>();

/**
 * Notes that a rest started at `at` by Done in the logger replaced the rest
 * ending at `deadline`, so its alert goes even if the change is handled after
 * that deadline.
 */
export function noteRestReplaced(deadline: number | null, at: number) {
  if (deadline !== null && deadline > at) replacedEarly.add(deadline);
}

/**
 * Whether the timer is still running, ran out or was ended before its time,
 * from what the workout records rather than when the change reached the
 * phone. `now` decides only when the record can't.
 */
function outcome(timer: Timer, content: ActivityContent, now: number): "running" | "ran" | "cancelled" {
  const { rest, hold, ended } = content.timers;
  if (timer.rest) {
    // A skip clears the deadline only while the rest runs.
    if (rest === null) return "cancelled";
    if (rest === timer.at) {
      // A hold started before the rest's end clears it.
      if (hold) return hold.start >= timer.at ? "ran" : "cancelled";
      return content.alert?.at === timer.at ? "running" : "ran";
    }
    // Done started another rest. The Watch's Done waits for the rest to end;
    // the logger notes a Done before it.
    if (replacedEarly.delete(timer.at)) return "cancelled";
    return now >= timer.at ? "ran" : "cancelled";
  }
  if (hold?.end === timer.at) return hold.done ? "ran" : "running";
  if (ended?.end === timer.at) return ended.ranOut ? "ran" : "cancelled";
  return now >= timer.at ? "ran" : "cancelled";
}

/**
 * Returns a function that brings the Live Activity and the timer alert in
 * line with the content it's given, calling `controls` only for changes. It
 * owns the timer alert. Its first call cancels alerts an earlier run left
 * still to come, and removes ones shown for other workouts. Alerts shown for
 * the workout in progress stay while it's in progress, through later rests
 * and skips, and are removed once it's finished, discarded or replaced.
 * An alert whose rest or hold ran out, as the workout and its last hold
 * record them, is left to go off. A rest or hold ended before its time,
 * skipped, stopped or replaced, removes its own alert, even when the change
 * arrives after that time or the alert has shown; other alerts whose time
 * has come stay. So does a rest that ran out and was then skipped on another
 * device. `now` reads the clock for a change the record can't place.
 * A show that fails, such as starting an activity while the app is in the
 * background, is tried again with the next content.
 */
export function activitySync(controls: ActivityControls, now: () => number = Date.now) {
  let shown: ActivityContent | null = null;
  let alert: string | null | undefined;
  /** The rest or hold of the current alert. */
  let timer: Timer | null = null;
  /** A rest that ran out while the workout still records its deadline. */
  let ranRest: number | null = null;
  /** The workout in progress at the last call, whose shown alerts stay. */
  let owner: string | null = null;
  return (content: ActivityContent | null) => {
    if (!sameActivity(shown, content)) {
      const previous = shown;
      shown = content;
      if (content) {
        const { workoutId, workoutName, startedAt, state, staleAt } = content;
        void controls.show({ workoutId, workoutName, startedAt, state, staleAt }).catch(() => {
          if (shown === content) shown = null;
        });
      } else if (previous) void controls.end(previous.workoutId).catch(ignore);
    }
    const next = content?.alert ?? null;
    const workoutId = content?.workoutId ?? null;
    // Workout IDs compare without case: a workout started on the Watch can
    // come back from Fitness in lower case and is still the same workout.
    const identity = workoutId?.toLowerCase() ?? null;
    // The same alert for another workout is a new alert.
    const key = next ? JSON.stringify({ ...next, workoutId: identity }) : null;
    const first = alert === undefined;
    // Its workout was finished, discarded or replaced, here or on another device.
    const changed = first || identity !== owner;
    const alertChanged = changed || key !== alert;
    const cancelled: number[] = [];
    // A rest that has run out when the workout first shows, as after a
    // relaunch, is followed in case another device skipped it.
    if (changed)
      ranRest = content?.timers.rest != null && content.alert?.at !== content.timers.rest ? content.timers.rest : null;
    else if (content) {
      // A rest that ran out here, skipped on another device that saw it running.
      if (ranRest !== null && content.timers.rest !== ranRest) {
        if (content.timers.rest === null) cancelled.push(ranRest);
        ranRest = null;
      }
      const result = alertChanged && timer ? outcome(timer, content, now()) : "running";
      if (timer && result === "cancelled") cancelled.push(timer.at);
      if (timer?.rest && result === "ran" && content.timers.rest === timer.at) ranRest = timer.at;
    }
    if (!alertChanged && cancelled.length === 0) return;
    if (alertChanged) {
      alert = key;
      owner = identity;
      timer = next && content ? { at: next.at, rest: content.state.phase === "rest" } : null;
    }
    // Scheduling keeps the same alert, so a relaunch doesn't remove it, and
    // keeps alerts shown for this workout.
    if (next && workoutId) controls.scheduleAlert(next.title, next.body, next.at, workoutId, cancelled);
    else if (!workoutId) controls.cancelAlert();
    // An alert that ran out is left to go off and stay shown.
    else if (changed || cancelled.length > 0) controls.resetAlerts(workoutId, cancelled);
  };
}

/**
 * Runs `show` and `end` one at a time, in the order asked. A show still
 * waiting for ActivityKit can't bring back an activity that a later end
 * removed.
 */
export function serialActivities<T extends Pick<ActivityControls, "show" | "end">>(controls: T) {
  let last: Promise<void> = Promise.resolve();
  const run = (work: () => Promise<void>) => {
    const next = last.then(work, work);
    last = next.catch(ignore);
    return next;
  };
  return {
    show: (content: Parameters<ActivityControls["show"]>[0]) => run(() => controls.show(content)),
    end: (workoutId: string | null) => run(() => controls.end(workoutId)),
  };
}
