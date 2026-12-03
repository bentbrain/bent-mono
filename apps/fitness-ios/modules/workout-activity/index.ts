import { requireOptionalNativeModule } from "expo";
import type { EventSubscription } from "expo";

/** The Live Activity content, as `activityContent` builds it. Times are milliseconds since 1970. */
type WorkoutActivityContent = {
  workoutId: string;
  workoutName: string;
  startedAt: number;
  state: {
    phase: "lift" | "rest" | "ready" | "hold";
    title: string;
    exercise: string;
    detail: string;
    doneTitle: string;
    doneDetail: string;
    completed: number;
    total: number;
    timerStart: number | null;
    timerEnd: number | null;
    finalEnd: number | null;
  };
  staleAt: number | null;
};

type WorkoutActivityNative = {
  /** Whether Live Activities are on for the app in Settings. */
  isEnabled(): boolean;
  /** Starts the activity for the workout, or updates it. Activities for other workouts end. */
  show(content: WorkoutActivityContent): Promise<void>;
  /** Ends the workout's activity, or every workout activity with null. */
  end(workoutId: string | null): Promise<void>;
  /** The workouts with an activity showing. */
  showing(): string[];
  /**
   * Replaces the pending timer alert, unless iOS won't show it. `cancelled`
   * lists the ends of rests and holds ended before their time, whose alerts go
   * even if their time has come or they've shown.
   */
  scheduleAlert(title: string, body: string, at: number, workoutId: string, cancelled: number[]): void;
  cancelAlert(): void;
  /**
   * Cancels timer alerts still to come, and removes ones shown for other
   * workouts. Alerts of this workout whose time has come stay, apart from the
   * ones for `cancelled`, the ends of rests and holds ended before their time.
   */
  resetAlerts(workoutId: string, cancelled: number[]): void;
  /** Whether the workout logger is on screen. Timer alerts show in the app only when it isn't. */
  setLoggerShowing(showing: boolean): void;
  /** Whether a timer alert can show as a banner while the app is open. */
  bannersShow(): Promise<boolean>;
  /** Whether iOS showed the timer alert for this workout and time as a banner while the app was open. */
  alertShownAsBanner(workoutId: string, at: number): boolean;
};

/** The daily workout reminders. Times are milliseconds since 1970. */
type WorkoutRemindersNative = {
  /** Whether notifications are allowed for the app. */
  permission(): Promise<"granted" | "denied" | "undetermined">;
  /** Asks iOS for notification permission if it hasn't asked, and resolves whether reminders can show. */
  requestPermission(): Promise<boolean>;
  /**
   * Brings the pending reminders for the account `owner` in line with these.
   * Resolves "denied" when notifications are off for the app; rejects when iOS refused one.
   */
  schedule(
    owner: string,
    reminders: { day: string; at: number; title: string; body: string }[],
  ): Promise<"scheduled" | "denied">;
  /** Removes pending and delivered reminders, and forgets a tap not yet handled. */
  cancel(): Promise<void>;
  /** The reminder tapped before JavaScript listened, once: its day and account. */
  takeOpened(): { day: string; owner: string } | null;
  addListener(event: "onReminderOpened", listener: (event: { day: string; owner: string }) => void): EventSubscription;
};

/** The Today widget's snapshot, shared with the widget extension through the App Group. */
type WorkoutWidgetNative = {
  /** Writes the snapshot JSON for the widget and reloads its timelines. Rejects JSON the widget can't read. */
  save(json: string): Promise<void>;
  /** Deletes the snapshot and reloads the widget's timelines. */
  clear(): Promise<void>;
};

/** The native module, or null where it isn't linked, such as in unit tests. */
export const WorkoutActivity = requireOptionalNativeModule<WorkoutActivityNative>("WorkoutActivity");

/** The reminders module, or null where it isn't linked. */
export const WorkoutReminders = requireOptionalNativeModule<WorkoutRemindersNative>("WorkoutReminders");

/** The widget module, or null where it isn't linked. */
export const WorkoutWidget = requireOptionalNativeModule<WorkoutWidgetNative>("WorkoutWidget");

type WorkoutWatchNative = {
  setRunVoiceScope(scope: string | null): void;
  startRun(day: string, sessionId?: string): Promise<boolean>;
  startStrength(workoutId: string): Promise<boolean>;
  publish(snapshot: string): void;
  isPending(token: string): boolean;
  reply(token: string, message: string | null, fresh?: boolean): void;
  addListener(
    event: "onCommand",
    listener: (message: { token: string; request?: string | null }) => void,
  ): EventSubscription;
};

/** The iPhone side of the watch companion. */
export const WorkoutWatch = requireOptionalNativeModule<WorkoutWatchNative>("WorkoutWatch");
