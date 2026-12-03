import { useEffect, useState } from "react";
import { View } from "react-native";
import { formatDate } from "@bent/fitness-contracts/domain";
import type { Exercise, RecordEntry } from "@bent/fitness-contracts/domain";
import { elapsedSeconds, formatDuration } from "@bent/fitness-contracts/timing";
import { Button } from "../../ui/Button";
import { Badge, Card, EmptyState, Meter, Screen } from "../../ui/Layout";
import { AppText } from "../../ui/Text";
import { useAccount } from "../../account/AccountProvider";
import { historyResultParams } from "../progress/history";
import { helpTitle } from "../shared/exercise";
import { workoutProgress } from "./logic";
import { useWeekNavigation } from "./navigation";

/** A "How to" button that opens the exercise guide sheet. */
export function ExerciseHelp({ id, prescription }: { id: string; prescription?: Exercise }) {
  const navigation = useWeekNavigation();
  const { settings } = useAccount();
  return (
    <Button
      label="How to"
      icon="info.circle"
      tone="tinted"
      size="compact"
      accessibilityLabel={`How to do ${helpTitle(id, settings, prescription)}`}
      onPress={() => navigation.navigate("ExerciseGuide", { id, prescription })}
      testID={`exercise-help-${id}`}
    />
  );
}

/**
 * Results recorded on the day that no session card shows, such as an Apple
 * Health run on a strength day. View results opens the one result, or the
 * day when there are several.
 */
export function RecordedPanel({ day, text, resultIds }: { day: string; text: string; resultIds: string[] }) {
  const navigation = useWeekNavigation();
  const { setDate } = useAccount();
  return (
    <Card testID="recorded-panel">
      <AppText textRole="footnote" tone="secondary">
        {text}
      </AppText>
      <Button
        label="View results"
        tone="secondary"
        icon="list.bullet.clipboard"
        onPress={() => {
          setDate(day);
          navigation.navigate("ProgressTab", {
            screen: "History",
            params: historyResultParams(resultIds.length === 1 ? resultIds[0] : undefined),
            initial: false,
          });
        }}
        testID="view-recorded-results"
      />
    </Card>
  );
}

/** The unfinished workout, with its elapsed time and a way back into it. */
export function ResumePanel({ record }: { record: RecordEntry }) {
  const navigation = useWeekNavigation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (record.data.kind !== "workout") return null;
  const workout = record.data;
  const { handled, total, fraction } = workoutProgress(workout);
  const elapsed = formatDuration(elapsedSeconds(workout.startedAt, now));
  return (
    <Card tone="ink" testID="resume-panel">
      <View className="flex-row flex-wrap items-center gap-2">
        <Badge label="Workout in progress" tone="volt" icon="figure.strengthtraining.traditional" />
        <AppText textRole="label" weight="medium" tone="inkMuted">
          {formatDate(workout.date)}
        </AppText>
      </View>
      <AppText textRole="title" weight="heavy" tone="ink" accessibilityRole="header">
        {workout.name}
      </AppText>
      <View className="flex-row items-baseline gap-4">
        <AppText
          textRole="title"
          weight="heavy"
          tone="volt"
          accessibilityRole="timer"
          accessibilityLabel={`Elapsed time ${elapsed}`}
          numeric
        >
          {elapsed}
        </AppText>
        <AppText textRole="footnote" tone="inkMuted" numeric>
          {handled}/{total} sets handled
        </AppText>
      </View>
      <Meter fraction={fraction} tone="onInk" />
      <Button
        label="Resume workout"
        icon="play.fill"
        onPress={() => navigation.navigate("Workout", { workoutId: record.id })}
        testID="resume-workout"
      />
    </Card>
  );
}

/** A plan, workout or run that cannot be opened from its link. */
export function Unavailable({ title }: { title: string }) {
  const navigation = useWeekNavigation();
  return (
    <Screen>
      <EmptyState
        icon="calendar.badge.exclamationmark"
        title={title}
        body="Open your current plan from your week."
        action={
          <Button label="Back to week" tone="tinted" onPress={() => navigation.popTo("Week")} testID="back-to-week" />
        }
      />
    </Screen>
  );
}
