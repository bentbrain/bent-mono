import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState, View } from "react-native";
import type { Workout } from "@bent/fitness-contracts/domain";
import { formatDuration } from "@bent/fitness-contracts/timing";
import { Button } from "../../../ui/Button";
import { AppText } from "../../../ui/Text";
import { haptic } from "../../../ui/haptics";
import { cn, shape } from "../../../ui/typography";
import {
  holdEndsAt,
  holdFinishedAt,
  holdPhase,
  holdResult,
  holdSetOpen,
  phaseAnnouncement,
  phaseKey,
  phaseTitle,
  startHold,
} from "./hold";
import type { Hold, HoldEnd, HoldPhase } from "./hold";
import type { SetEntry } from "./session";

/*
 * Holds in progress, by workout. They live outside the logger, so a hold
 * keeps running when the logger closes, and the logger records it on return
 * if it ended meanwhile. They are kept in memory only.
 */
const holds = new Map<string, Hold>();
/** How each workout's last hold ended, so its alert can follow that outcome. */
const ended = new Map<string, HoldEnd>();
// Both maps are keyed by the workout ID in lower case, as Fitness stores it,
// so a hold keeps running when a workout an older build queued under an
// upper-case ID syncs.
const holdKey = (workoutId: string) => workoutId.toLowerCase();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
export const subscribeToHolds = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const workoutHold = (workoutId: string) => holds.get(holdKey(workoutId)) ?? null;
export const endedHold = (workoutId: string) => ended.get(holdKey(workoutId)) ?? null;

/** Stores the workout's hold. Removing one notes whether it ran to its end. */
function storeHold(workoutId: string, hold: Hold | null, ranOut = false) {
  const key = holdKey(workoutId);
  const previous = holds.get(key);
  if (hold) holds.set(key, hold);
  else {
    holds.delete(key);
    if (previous) ended.set(key, { end: holdEndsAt(previous), ranOut });
  }
  notify();
}

/** Whether a hold removed now has run to its end. */
const ranOutNow = (hold: Hold) => Date.now() >= holdEndsAt(hold);

/**
 * Forgets the workout's hold, for example after its set was handled on
 * another device. It ran out if its end has passed.
 */
export function forgetHold(workoutId: string) {
  const hold = holds.get(holdKey(workoutId));
  if (hold) storeHold(workoutId, null, ranOutNow(hold));
}

/** Forgets every hold, for example when the account's session ends. */
export function clearHolds() {
  holds.clear();
  ended.clear();
  notify();
}

/**
 * The workout's hold in progress, if any. `record` saves a set change from
 * the hold and returns whether it was saved; a finished hold starts the
 * exercise's rest from the moment it ended.
 */
export function useHoldTimer({
  workoutId,
  workout,
  record,
  onStart,
  bannerCovers = () => false,
}: {
  workoutId: string;
  workout: Workout;
  record: (hold: Hold, change: Partial<SetEntry>, at: number) => boolean;
  /** Called as a hold starts, for example to end a rest that is running. */
  onStart?: () => void;
  /**
   * Whether a notification banner gives the cue for a hold ending at this
   * time, so the logger doesn't give its own.
   */
  bannerCovers?: (at: number) => boolean;
}) {
  const hold = useSyncExternalStore(subscribeToHolds, () => workoutHold(workoutId));
  const setHold = useCallback((next: Hold | null, ranOut?: boolean) => storeHold(workoutId, next, ranOut), [workoutId]);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef({ record, onStart, workout, bannerCovers });
  useLayoutEffect(() => {
    latest.current = { record, onStart, workout, bannerCovers };
  });

  useEffect(() => {
    if (!hold) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setNow(Date.now());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [hold]);

  const phase: HoldPhase | null = hold ? holdPhase(hold, now) : null;
  const key = phase ? phaseKey(phase) : null;
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (!hold || !phase || key === announced.current) return;
    const first = announced.current === null;
    announced.current = key;
    if (phase.kind === "done") {
      // A set handled elsewhere since the hold started keeps that result.
      if (!holdSetOpen(latest.current.workout, hold)) {
        setHold(null, true);
        return;
      }
      const at = holdFinishedAt(hold);
      const saved = latest.current.record(hold, holdResult(hold, at) ?? {}, at);
      if (!saved || !latest.current.bannerCovers(holdEndsAt(hold))) {
        haptic(saved ? "success" : "error");
        AccessibilityInfo.announceForAccessibility(phaseAnnouncement(hold, phase));
      }
      setHold(null, true);
      return;
    }
    // A hold the logger reopens on shows its phase without a haptic.
    if (!first) haptic(phase.kind === "hold" ? "warning" : "medium");
    AccessibilityInfo.announceForAccessibility(phaseAnnouncement(hold, phase));
  }, [hold, phase, key, setHold]);

  const start = useCallback(
    (exerciseIndex: number, setIndex: number, targets: { seconds: number; right: number | null }) => {
      const started = startHold(workout, exerciseIndex, setIndex, targets, Date.now());
      if (!started) return false;
      announced.current = null;
      setNow(started.startedAt);
      setHold(started);
      latest.current.onStart?.();
      haptic("medium");
      return true;
    },
    [workout, setHold],
  );

  /** Ends the hold now, recording the seconds held so far. */
  const stop = useCallback(() => {
    if (!hold) return;
    const at = Date.now();
    const change = holdResult(hold, at);
    if (change && !latest.current.record(hold, change, at)) {
      haptic("error");
      return;
    }
    haptic("light");
    setHold(null, at >= holdEndsAt(hold));
  }, [hold, setHold]);

  /** Ends the hold because its set was handled at `at`, which says whether it ran out. */
  const end = useCallback(
    (at: number) => {
      if (hold) setHold(null, at >= holdEndsAt(hold));
    },
    [hold, setHold],
  );

  // A hold whose set was handled elsewhere, for example on another device, ends.
  const open = hold ? holdSetOpen(workout, hold) : true;
  useEffect(() => {
    if (hold && !open) setHold(null, ranOutNow(hold));
  }, [hold, open, setHold]);

  return { hold, phase: phase?.kind === "done" ? null : phase, now, start, stop, end };
}
export type HoldTimer = ReturnType<typeof useHoldTimer>;

/** The countdown and Stop button shown in a set while its hold runs. */
export function HoldCountdown({ timer, testID }: { timer: HoldTimer; testID: string }) {
  const { hold, phase, now } = timer;
  if (!hold || !phase) return null;
  const remaining = Math.max(0, Math.ceil((phase.endsAt - now) / 1000));
  const holding = phase.kind === "hold";
  const title = phaseTitle(phase);
  return (
    <View
      testID={testID}
      className={cn("gap-3 p-3", holding ? "bg-primary-soft" : "bg-card")}
      style={{ borderRadius: shape.control, borderCurve: "continuous" }}
    >
      <View
        className="flex-row items-end justify-between gap-3"
        accessible
        accessibilityRole="timer"
        accessibilityLabel={`${title}: ${formatDuration(remaining)}`}
      >
        <AppText textRole="footnote" weight="semibold" tone={holding ? "primary" : "secondary"} className="uppercase">
          {title}
        </AppText>
        <AppText
          testID={`${testID}-remaining`}
          weight="heavy"
          tone={holding ? "primary" : "default"}
          style={{ fontSize: 40, lineHeight: 46, fontVariant: ["tabular-nums"] }}
        >
          {formatDuration(remaining)}
        </AppText>
      </View>
      <Button
        label={holding ? "Stop and record" : "Cancel hold"}
        tone="secondary"
        icon="stop.fill"
        fullWidth
        testID={`${testID}-stop`}
        onPress={timer.stop}
      />
    </View>
  );
}
