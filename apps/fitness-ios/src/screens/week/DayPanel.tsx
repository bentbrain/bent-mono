import { formatRunSummaryStats, runCopy, runningContract, runTimeline } from "@bent/fitness-contracts/running";
import { extraSessionLocked, saveExtraSession, sessionCopy, sessionName } from "@bent/fitness-contracts/week";
import type { dayCards } from "@bent/fitness-contracts/week";
import { useState } from "react";
import { View } from "react-native";
import {
  effectivePrescription,
  formatDate,
  multipleSessionsContract,
  nextSession,
  regularSessionId,
  sessionMinutes,
  settingsId,
} from "@bent/fitness-contracts/domain";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Button } from "../../ui/Button";
import { Badge, Card, Notice } from "../../ui/Layout";
import { ListRow, ListSection } from "../../ui/List";
import { AppText } from "../../ui/Text";
import { historyResultParams } from "../progress/history";
import { ExerciseThumb, prescriptionText } from "../shared/exercise";
import { useWeekNavigation } from "./navigation";
import { ExerciseHelp, stateTone } from "./parts";
import { RunTimelineBar } from "./RunTimeline";
import type { useStartWorkout } from "./useStartWorkout";

function Body({ children }: { children: string }) {
  return (
    <AppText textRole="footnote" tone="secondary">
      {children}
    </AppText>
  );
}

/** The selected day: its session, how to start or record it, and what is next. */
export function DayPanel({
  day,
  info,
  recorded,
  showExercises,
  workout: { start, starting, active },
}: {
  day: string;
  info: ReturnType<typeof dayCards>[number];
  recorded: string | null;
  showExercises: boolean;
  workout: ReturnType<typeof useStartWorkout>;
}) {
  const { sync, settings, today, setDate } = useConfiguredAccount();
  const navigation = useWeekNavigation();
  const { plan } = info;
  const linkedId = plan.id ?? (sync.storedContract >= multipleSessionsContract ? regularSessionId : undefined);
  const label = day === today ? "Today" : formatDate(day);
  const upcoming = nextSession(settings, day, sync.records);
  const following = upcoming && upcoming.date !== day ? upcoming : undefined;
  const routine = plan.type === "strength" ? plan.routine : undefined;
  const done = info.state === "done";
  const [error, setError] = useState("");
  const canRemove = plan.id && day >= today && !done && !extraSessionLocked(settings, day, sync.records, plan.id);
  function remove(id: string) {
    const latest = sync.latest(settingsId);
    if (latest?.data?.kind !== "settings") return setError(sessionCopy.failed);
    const result = saveExtraSession(latest.data, day, today, sync.getRecords(), { id, run: null });
    if ("error" in result) setError(result.error);
    else if (!sync.put(result.settings, settingsId, latest.revision)) setError(sessionCopy.failed);
  }

  const openHistory = () => {
    setDate(day);
    navigation.navigate("ProgressTab", {
      screen: "History",
      params: historyResultParams(info.resultId),
      initial: false,
    });
  };
  const openRun = (date: string, sessionId?: string) => navigation.navigate("Run", { date, sessionId });

  const next = following ? (
    <AppText textRole="footnote" tone="muted" testID="next-session">
      Next: {formatDate(following.date)} ·{" "}
      {following.plan.type === "strength" && following.plan.routine ? (
        <AppText
          textRole="footnote"
          weight="semibold"
          tone="primary"
          accessibilityRole="link"
          onPress={() => {
            const nextRoutine = following.plan.routine;
            if (nextRoutine)
              navigation.navigate("Plan", {
                date: following.date,
                routineId: nextRoutine.id,
                sessionId: following.plan.id,
              });
          }}
        >
          {following.plan.routine.name}
        </AppText>
      ) : (
        <AppText
          textRole="footnote"
          weight="semibold"
          tone="primary"
          accessibilityRole="link"
          onPress={() => openRun(following.date, following.plan.id)}
        >
          {sessionName(following.plan)}
        </AppText>
      )}
    </AppText>
  ) : null;

  return (
    <>
      <Card testID="day-panel">
        <View className="flex-row flex-wrap items-center gap-2">
          <AppText textRole="footnote" weight="semibold" tone="secondary">
            {label}
          </AppText>
          <Badge label={info.status} tone={stateTone[info.state]} />
        </View>
        <AppText textRole="title" weight="bold" accessibilityRole="header">
          {info.name}
        </AppText>
        {done ? null : routine ? (
          <>
            <View className="flex-row flex-wrap gap-x-3 gap-y-1">
              <AppText textRole="footnote" tone="muted">
                About {sessionMinutes(routine, plan.intro)} min
              </AppText>
              <AppText textRole="footnote" tone="muted">
                {routine.exercises.length} exercises
              </AppText>
              <AppText textRole="footnote" tone="muted">
                {plan.intro ? "Introduction · up to 2 sets" : "Full sets"}
              </AppText>
            </View>
            <View className="gap-2">
              {day === today ? (
                <Button
                  label={starting ? "Opening workout…" : "Start workout"}
                  icon="play.fill"
                  busy={starting}
                  disabled={Boolean(active)}
                  onPress={() => start(routine, today, linkedId)}
                  testID="start-workout"
                />
              ) : null}
              <Button
                label="View workout plan"
                tone={day === today ? "secondary" : "primary"}
                icon="list.bullet"
                onPress={() => navigation.navigate("Plan", { date: day, routineId: routine.id, sessionId: plan.id })}
                testID="view-plan"
              />
            </View>
            {day < today ? <Body>Not recorded. Open the plan to log it for this date or do it today.</Body> : null}
          </>
        ) : plan.type === "run" ? (
          (() => {
            const timeline = plan.run ? runTimeline(plan.run) : undefined;
            const stats = timeline ? formatRunSummaryStats(timeline) : "";
            return (
              <>
                {timeline ? (
                  <View className="gap-2">
                    {stats ? (
                      <AppText textRole="footnote" tone="muted">
                        {stats}
                      </AppText>
                    ) : null}
                    <RunTimelineBar timeline={timeline} size="compact" showFormula />
                  </View>
                ) : (
                  <Body>{runCopy.easy}</Body>
                )}
                <Button
                  label={
                    plan.run || day > today || (day === today && sync.storedContract >= runningContract)
                      ? "View run plan"
                      : "Record run"
                  }
                  icon="figure.run"
                  onPress={() => openRun(day, plan.id)}
                  testID="record-run"
                />
              </>
            );
          })()
        ) : (
          <>
            <Body>
              {upcoming
                ? "A recovery day. Light walking is fine."
                : "No training days are scheduled. Choose days in Repeating week."}
            </Body>
            {day >= today && sync.storedContract >= runningContract ? (
              <Button
                label={runCopy.schedule}
                tone="secondary"
                onPress={() => navigation.navigate("Run", { date: day, editPlan: true })}
              />
            ) : null}
            {upcoming ? null : (
              <Button
                label="Edit repeating week"
                tone="tinted"
                icon="calendar"
                onPress={() => navigation.navigate("Schedule")}
                testID="edit-repeating-week"
              />
            )}
            {next}
            {day <= today ? (
              <Button
                label="Record an unscheduled run"
                tone="secondary"
                icon="figure.run"
                onPress={() => openRun(day)}
                testID="record-unscheduled-run"
              />
            ) : null}
          </>
        )}
        {recorded || done ? (
          <>
            {recorded ? <Body>{recorded}</Body> : null}
            <Button
              label="View results"
              tone="secondary"
              icon="list.bullet.clipboard"
              onPress={openHistory}
              testID="view-results"
            />
            {done ? next : null}
          </>
        ) : null}
        {canRemove && plan.id ? (
          <Button
            label={sessionCopy.remove}
            tone="secondary"
            onPress={() => {
              if (plan.id) remove(plan.id);
            }}
          />
        ) : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
      </Card>
      {showExercises && routine && !done ? (
        <ListSection title={`${routine.name} exercises`} testID="day-exercises">
          {routine.exercises.map((exercise, index) => (
            <ListRow
              key={`${exercise.id}:${index}`}
              label={exercise.name}
              description={prescriptionText(effectivePrescription(exercise, plan.intro))}
              leading={<ExerciseThumb id={exercise.id} width={64} />}
              trailing={<ExerciseHelp id={exercise.id} prescription={effectivePrescription(exercise, plan.intro)} />}
            />
          ))}
        </ListSection>
      ) : null}
    </>
  );
}
