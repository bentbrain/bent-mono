import { useIsFocused } from "@react-navigation/native";
import { useKeepAwake } from "expo-keep-awake";
import { useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { formatDate, loadNote } from "@bent/fitness-contracts/domain";
import type { RecordEntry, Settings, Workout } from "@bent/fitness-contracts/domain";
import { useAccount } from "../../../account/AccountProvider";
import type { Sync } from "../../../account/AccountProvider";
import { drafts } from "../../../data/storage";
import { Button } from "../../../ui/Button";
import { Notice, Screen, SectionTitle } from "../../../ui/Layout";
import { AppText } from "../../../ui/Text";
import { haptic } from "../../../ui/haptics";
import { shape } from "../../../ui/typography";
import { bannerGivesCue, noteRestReplaced } from "./activity";
import { ExerciseList } from "./ExerciseList";
import { useHoldTimer } from "./HoldTimer";
import { forgetRestOverride, setKeys, storedRestOverride, workoutRestKey } from "./inputs";
import { InputNotices, NotesField } from "./InputNotices";
import { RestControls, SessionTimer } from "./SessionTimer";
import { applySetChange, finishChange, sessionProgress } from "./session";
import { alertShownAsBanner, endWorkoutActivity, useLoggerShowing, useTimerBanners } from "./useWorkoutActivity";
import { draftBackend, useWorkoutInputs } from "./useWorkoutInputs";

/**
 * The logger for a workout in progress: timers, every exercise and set,
 * notes, finishing and discarding. The screen stays awake while it is open.
 * The account keeps the Live Activity in step with the workout.
 */
export function WorkoutEditor({
  entry,
  settings,
  sync,
  owner,
  onFinish,
  onDiscard,
}: {
  entry: RecordEntry & { data: Workout };
  settings: Settings;
  sync: Sync;
  owner: string;
  onFinish: () => void;
  onDiscard: () => void;
}) {
  useKeepAwake("bent-fitness-workout");
  // Behind another tab the logger stays mounted; see `bannerGivesCue`.
  const focused = useIsFocused();
  useLoggerShowing(focused);
  const banners = useTimerBanners(focused);
  const bannerCovers = (at: number) => bannerGivesCue(focused, banners, alertShownAsBanner(entry.id, at));
  const workout = entry.data;
  // Saves name the revision this editor last showed, plus its own saves
  // since. If another device changed or finished the workout first, the save
  // is refused on this iPhone and the typed values stay for review, rather
  // than queueing an edit Fitness refuses.
  const expected = useRef(entry.revision);
  useEffect(() => {
    expected.current = entry.revision;
  }, [entry.revision]);
  const inputs = useWorkoutInputs({
    workout,
    units: settings.units,
    owner,
    workoutId: entry.id,
    save: (next) => {
      if (!sync.put(next, entry.id, expected.current)) return false;
      expected.current += 1;
      return true;
    },
  });
  // The header's sync status says when typed values wait on this iPhone.
  const { setInputPending } = useAccount();
  useEffect(() => {
    setInputPending(inputs.pending);
    return () => setInputPending(false);
  }, [inputs.pending, setInputPending]);
  const progress = sessionProgress(workout);
  const history = sync.records.filter((record) => record.id !== entry.id);
  const restKey = workoutRestKey(entry.id);
  // The workout ID in lower case, so a workout an older build queued under an
  // upper-case ID keeps the rest length chosen here once it syncs.
  const workoutKey = entry.id.toLowerCase();
  const [restOverride, setRestOverride] = useState<number | null>(() => {
    try {
      return storedRestOverride((key) => drafts.get(owner, key), workoutKey);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      setRestOverride(storedRestOverride((key) => drafts.get(owner, key), workoutKey));
    } catch {
      setRestOverride(null);
    }
  }, [owner, workoutKey]);

  function clearRestOverride() {
    setRestOverride(null);
    try {
      forgetRestOverride(draftBackend(owner), entry.id);
    } catch {
      // Ignore unavailable device storage.
    }
  }

  /** Sets the rest's deadline, as tapped at `at`. */
  function setRest(restUntil: number | null, at = Date.now()) {
    let replaced: number | null = null;
    const saved = inputs.commit({
      keys: [],
      change: (current) => {
        replaced = current.restUntil !== restUntil ? current.restUntil : null;
        return { ...current, restUntil };
      },
      place: "timer",
    });
    // A new rest ends one still running early, and its alert with it.
    if (saved && restUntil !== null) noteRestReplaced(replaced, at);
  }

  function setRestLength(seconds: number | null) {
    if (seconds === null) {
      clearRestOverride();
      return;
    }
    setRestOverride(seconds);
    try {
      drafts.set(owner, restKey, String(seconds));
    } catch {
      // Keep the override for this session when device storage is unavailable.
    }
  }

  const hold = useHoldTimer({
    workoutId: entry.id,
    workout,
    bannerCovers,
    record: (held, change, at) =>
      inputs.commit({
        keys: setKeys(held.exerciseIndex, held.setIndex),
        place: `${held.exerciseIndex}:${held.setIndex}`,
        change: (current) =>
          applySetChange(current, held.exerciseIndex, held.setIndex, change, {
            startRest: true,
            now: at,
            restSeconds: restOverride,
          }),
      }),
    // Starting a hold ends a rest that is still running.
    onStart: () => {
      if (workout.restUntil !== null && workout.restUntil > Date.now()) setRest(null);
    },
  });

  function finish() {
    if (inputs.commit({ change: finishChange(new Date()) })) {
      endWorkoutActivity(entry.id);
      haptic("success");
      onFinish();
    } else haptic("error");
  }

  function discard() {
    // The discard names the version shown when it was asked for, so edits
    // from another device that arrive meanwhile are not deleted.
    const shown = expected.current;
    Alert.alert("Discard this workout?", "Discard this unfinished workout and the values typed on this device?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Discard draft",
        style: "destructive",
        onPress: () => {
          if (sync.put(null, entry.id, shown)) {
            endWorkoutActivity(entry.id);
            inputs.clear();
            onDiscard();
          }
        },
      },
    ]);
  }

  return (
    <Screen testID="screen-workout" stickyHeaderIndices={[1]}>
      <View className="-mb-3 gap-1.5">
        <AppText textRole="footnote" weight="semibold" tone="muted" className="uppercase">
          In progress · {formatDate(workout.date)}
        </AppText>
        <AppText textRole="largeTitle" weight="bold" accessibilityRole="header">
          {workout.name}
        </AppText>
      </View>

      <View className="bg-screen pb-2 pt-3">
        <SessionTimer
          workout={workout}
          error={inputs.message?.place === "timer" ? inputs.message.text : undefined}
          onRest={setRest}
          bannerCovers={bannerCovers}
        />
      </View>

      <View className="gap-6">
        <RestControls workout={workout} restOverride={restOverride} onRest={setRest} onRestLength={setRestLength} />
        <Notice tone="info">
          Warm up for 5 minutes, then do light practice sets. Keep 2–3 reps in reserve.{" "}
          {loadNote(
            workout.exercises.map((exercise) => exercise.prescription),
            settings.units,
          )}{" "}
          Each side has its own reps.
        </Notice>

        <InputNotices inputs={inputs} />

        <ExerciseList
          workout={workout}
          settings={settings}
          inputs={inputs}
          history={history}
          startRest
          restOverride={restOverride}
          hold={hold}
        />

        <NotesField inputs={inputs} />

        <View className="gap-3">
          {inputs.message?.place === "finish" ? <Notice tone="danger">{inputs.message.text}</Notice> : null}
          <Button
            label="Finish workout"
            icon="flag.checkered"
            fullWidth
            testID="finish-workout"
            disabled={progress.next !== undefined}
            accessibilityHint={progress.next ? "Mark each set Done or Skipped to finish." : undefined}
            onPress={finish}
          />
          <AppText textRole="footnote" tone="muted" className="px-1">
            Mark each set Done or Skipped to finish. Skipped sets do not count towards a weight increase. Results sync
            when the save status says Saved.
          </AppText>
        </View>

        <View className="gap-3 bg-card p-4" style={{ borderRadius: shape.card, borderCurve: "continuous" }}>
          <SectionTitle>Discard this workout</SectionTitle>
          <AppText textRole="footnote" tone="muted">
            This removes the draft. Completed history stays available.
          </AppText>
          <Button
            label="Discard draft"
            tone="danger"
            icon="trash"
            fullWidth
            testID="discard-workout"
            onPress={discard}
          />
        </View>
      </View>
    </Screen>
  );
}
