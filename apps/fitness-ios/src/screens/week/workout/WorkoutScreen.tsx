import { sameRecordId } from "@bent/fitness-contracts/domain";
import { workoutCompletedTitle } from "@bent/fitness-contracts/ket";
import { historyNotice } from "../../progress/notice";
import type { StaticScreenProps } from "@react-navigation/native";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useConfiguredAccount } from "../../../account/AccountProvider";
import { useTabNavigation } from "../../../navigation/hooks";
import { Button } from "../../../ui/Button";
import { EmptyState, Notice, Screen } from "../../../ui/Layout";
import { shareJson } from "../../settings/share";
import { WorkoutInputStore, forgetWorkoutInputs } from "./inputs";
import { draftBackend } from "./useWorkoutInputs";
import { WorkoutEditor } from "./WorkoutEditor";

/** A workout: the logger while it is in progress, a link to History once finished. */
export function WorkoutScreen({ route }: StaticScreenProps<{ workoutId: string }>) {
  const { workoutId } = route.params;
  const { sync, settings, owner, today, setDate } = useConfiguredAccount();
  const navigation = useTabNavigation<"WeekTab">();
  // A workout an older build queued under an upper-case ID shows in lower
  // case once it syncs, so the open route still finds it.
  const entry = sync.records.find((record) => sameRecordId(record.id, workoutId));
  // Values typed here but not saved, for example when another device
  // finished the workout first. They stay until exported or discarded.
  const finished = entry?.data.kind === "workout" && Boolean(entry.data.finishedAt);
  // Each discard reads the drafts again, as does each time the workout shows as finished.
  const [discards, setDiscards] = useState(0);
  const leftover = useMemo(() => {
    const none = { typed: {}, retained: null };
    if (!finished) return none;
    try {
      const store = new WorkoutInputStore(draftBackend(owner), workoutId);
      return { typed: store.buffer, retained: store.retained };
    } catch {
      return none;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each discard reads the drafts again.
  }, [finished, discards, owner, workoutId]);
  // An export or discard error belongs to the drafts it was shown for.
  const [draftError, setDraftError] = useState<{ drafts: typeof leftover; text: string } | null>(null);
  const exportError = draftError?.drafts === leftover ? draftError.text : "";
  // The drafts shown now, so an export that finishes later reports only on them.
  const shownDrafts = useRef(leftover);
  useEffect(() => {
    shownDrafts.current = leftover;
  }, [leftover]);
  function retainedDraft() {
    try {
      return new WorkoutInputStore(draftBackend(owner), workoutId).retained !== null;
    } catch {
      return false;
    }
  }

  function backToWeek() {
    navigation.popToTop();
  }
  function openHistory(date: string) {
    setDate(date);
    navigation.navigate("ProgressTab", { screen: "History" });
  }

  if (!entry || entry.data.kind !== "workout")
    return (
      <Screen testID="screen-workout">
        <EmptyState
          icon="calendar.badge.exclamationmark"
          title="Workout unavailable"
          body="Open your current plan from your week."
          action={<Button label="Back to week" tone="tinted" testID="workout-back-to-week" onPress={backToWeek} />}
        />
      </Screen>
    );
  const workout = entry.data;
  if (workout.finishedAt)
    return (
      <Screen testID="screen-workout">
        <EmptyState
          icon="checkmark.seal"
          title={workoutCompletedTitle}
          ket="celebrate"
          body="View your results in History. Check the save status before closing the app."
          action={
            <Button label="Open history" testID="workout-open-history" onPress={() => openHistory(workout.date)} />
          }
        />
        {Object.keys(leftover.typed).length || leftover.retained ? (
          <Notice
            tone="warning"
            testID="workout-leftover"
            action={
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label="Export typed values"
                  tone="secondary"
                  size="compact"
                  testID="workout-leftover-export"
                  onPress={() => {
                    const drafts = leftover;
                    void shareJson(
                      "fitness-typed-values.json",
                      JSON.stringify(
                        {
                          format: "fitness-typed-values-v1",
                          workoutId,
                          typed: drafts.typed,
                          ...(drafts.retained ? { retained: drafts.retained } : {}),
                        },
                        null,
                        2,
                      ),
                      "Export typed values",
                    ).catch((e: unknown) => {
                      if (shownDrafts.current !== drafts) return;
                      setDraftError({
                        drafts,
                        text: e instanceof Error ? e.message : "The values could not be exported.",
                      });
                    });
                  }}
                />
                <Button
                  label="Discard them"
                  tone="danger"
                  size="compact"
                  testID="workout-leftover-discard"
                  onPress={() => {
                    try {
                      forgetWorkoutInputs(draftBackend(owner), workoutId);
                      setDiscards((count) => count + 1);
                    } catch {
                      setDraftError({ drafts: leftover, text: "The typed values could not be removed. Try again." });
                    }
                  }}
                />
              </View>
            }
          >
            {exportError ||
              (Object.keys(leftover.typed).length
                ? "Values typed on this iPhone were not saved, because this workout was finished first. Export them to keep a copy, or discard them."
                : "This iPhone kept an earlier draft of values typed for this workout. Export it to keep a copy, or discard it.")}
          </Notice>
        ) : null}
      </Screen>
    );
  return (
    <WorkoutEditor
      // The ID's case can change as the workout syncs; the editor stays.
      key={entry.id.toLowerCase()}
      entry={{ ...entry, data: workout }}
      settings={settings}
      sync={sync}
      owner={owner}
      onFinish={() => {
        // An older copy of typed values stays on the finished workout, which
        // offers it for export or discard.
        if (retainedDraft()) return;
        historyNotice.set(workoutCompletedTitle, entry.id);
        openHistory(workout.date);
        backToWeek();
      }}
      onDiscard={() => {
        setDate(today);
        backToWeek();
      }}
    />
  );
}
