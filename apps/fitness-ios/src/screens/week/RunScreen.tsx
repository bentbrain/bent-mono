import { useState } from "react";
import { View } from "react-native";
import type { StaticScreenProps } from "@react-navigation/native";
import { WorkoutWatch } from "../../../modules/workout-activity";
import {
  completedActivity,
  formatDate,
  multipleSessionsContract,
  plannedSession,
  regularSessionId,
  scheduled,
  scheduledSessions,
  sessionResults,
} from "@bent/fitness-contracts/domain";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Button } from "../../ui/Button";
import { DateField, NumberField, TextField } from "../../ui/Form";
import { haptic } from "../../ui/haptics";
import { Card, Notice, Screen } from "../../ui/Layout";
import { AppText } from "../../ui/Text";
import { activeWorkout, editStatus, isDay, parseRun, runForm, runSummary } from "./logic";
import type { Opened, Run } from "./logic";
import { useWeekNavigation } from "./navigation";
import { Unavailable } from "./parts";
import { runCopy, runningContract } from "@bent/fitness-contracts/running";
import { extraSessionLocked, lockedDay, runSessionLink, sessionCopy } from "@bent/fitness-contracts/week";
import { RunPlanEditor } from "./RunPlanEditor";
import { RunStepsTimeline } from "./RunTimeline";

/**
 * Records a completed run, or edits one. Saving checks the run still
 * matches the version the form opened with, so a change made on another
 * device is never overwritten without a choice.
 */
export function RunScreen({
  route,
}: StaticScreenProps<{ date: string; runId?: string; editPlan?: boolean; sessionId?: string; addSession?: boolean }>) {
  const { sync, settings, date: selectedDate, today, setDate } = useConfiguredAccount();
  const navigation = useWeekNavigation();
  const { runId, editPlan, sessionId, addSession } = route.params;
  const live = sync.records.find((record) => record.id === runId);
  // The run version the form opened with. Saving checks it is still current.
  const [editing, setEditing] = useState<Opened<Run> | undefined>(() =>
    live?.data.kind === "run" ? { id: live.id, revision: live.revision, data: live.data } : undefined,
  );
  const [checked, setChecked] = useState<"changed" | "removed">();
  const run = editing?.data;
  const saved = live?.data.kind === "run" ? live.data : undefined;
  const derived = editStatus(editing, live);
  const status = derived === "current" ? checked : derived;
  const day = run?.date || route.params.date || selectedDate;
  const [values, setValues] = useState(() => runForm(run, day, today));
  const [error, setError] = useState("");
  const [editingPlan, setEditingPlan] = useState(
    !runId &&
      Boolean(
        (addSession && sync.storedContract >= multipleSessionsContract) ||
        (editPlan && sync.storedContract >= runningContract),
      ),
  );
  const [openingWatch, setOpeningWatch] = useState(false);
  const [watchStatus, setWatchStatus] = useState<"delivered" | "failed">();

  async function startRun() {
    if (openingWatch || !WorkoutWatch) return;
    setOpeningWatch(true);
    setWatchStatus(undefined);
    try {
      const delivered = await WorkoutWatch.startRun(day, runLink.planSessionId);
      setWatchStatus(delivered ? "delivered" : "failed");
    } catch {
      setWatchStatus("failed");
    } finally {
      setOpeningWatch(false);
    }
  }

  if (!isDay(day) || (runId && !editing)) return <Unavailable title="Run unavailable" />;

  const selected = sessionId ? plannedSession(settings, day, sessionId) : undefined;
  if (sessionId && selected?.type !== "run") return <Unavailable title={sessionCopy.unavailable} />;
  const plan = selected ?? scheduled(settings, day);
  const datedSessionId = sessionId === regularSessionId ? undefined : sessionId;
  const sessionDone = sessionResults(scheduledSessions(settings, day), completedActivity(sync.records).get(day)).has(
    datedSessionId,
  );
  const runLink = runSessionLink(settings, day, sessionId, sync.records, sync.storedContract);
  const canStart = !sessionDone && !activeWorkout(sync.records);
  const canEdit =
    !run &&
    (datedSessionId
      ? day >= today && !extraSessionLocked(settings, day, sync.records, datedSessionId)
      : !lockedDay(day, today, sync.records) && plan.type !== "strength" && sync.storedContract >= runningContract);
  function closePlan() {
    if (editPlan || addSession) navigation.goBack();
    else setEditingPlan(false);
  }
  const update = (field: keyof typeof values) => (text: string) => {
    setValues((current) => ({ ...current, [field]: text }));
    setError("");
  };

  function savedVersion(): Opened<Run> | undefined {
    const current = editing ? sync.latest(editing.id) : undefined;
    return editing && current?.data?.kind === "run"
      ? { id: editing.id, revision: current.revision, data: current.data }
      : undefined;
  }

  function save(target: Opened<Run> | undefined) {
    const result = parseRun(values, today);
    if ("error" in result) {
      haptic("error");
      setError(result.error);
      return;
    }
    if (target) {
      const state = editStatus(target, sync.latest(target.id));
      if (state !== "current") {
        haptic("warning");
        setChecked(state);
        setError("");
        return;
      }
    }
    const link =
      result.run.date !== day
        ? { unplanned: target?.data.unplanned }
        : target
          ? { planSessionId: target.data.planSessionId, unplanned: target.data.unplanned }
          : runLink;
    if (
      sync.put(
        {
          ...result.run,
          ...(link.planSessionId ? { planSessionId: link.planSessionId } : {}),
          ...(link.unplanned ? { unplanned: true } : {}),
        },
        target?.id,
        target?.revision ?? 0,
      )
    ) {
      haptic("success");
      setDate(result.run.date);
      // Show the saved run in History, and close this form under it.
      navigation.navigate("ProgressTab", { screen: "History", initial: false });
      navigation.goBack();
    } else {
      haptic("error");
      setError(`The run could not be queued. ${sync.error || "Resolve the sync message and try again."}`);
    }
  }

  return (
    <Screen testID="screen-run">
      <View className="gap-1 px-1">
        <AppText textRole="footnote" weight="medium" tone="muted">
          {run ? "Recorded run" : "Run plan"} · {formatDate(day)}
        </AppText>
        <AppText textRole="largeTitle" weight="bold" accessibilityRole="header">
          {run ? "Run" : ((addSession ? undefined : plan.run?.name) ?? (editPlan || addSession ? "Run" : "Easy run"))}
        </AppText>
        {!run && plan.type === "run" && !plan.run && !editingPlan ? (
          <AppText textRole="footnote" tone="secondary">
            {runCopy.easy}
          </AppText>
        ) : null}
      </View>
      {!run && plan.run && !editingPlan ? (
        <Card>
          <AppText textRole="headline" weight="bold" accessibilityRole="header">
            {runCopy.steps}
          </AppText>
          <RunStepsTimeline run={plan.run} />
        </Card>
      ) : null}
      {!run && plan.run && day === today && canStart && WorkoutWatch && !editingPlan ? (
        <Card>
          <Button
            label={openingWatch ? "Sending to Apple Watch…" : "Start on Apple Watch"}
            busy={openingWatch}
            onPress={() => void startRun()}
          />
          {watchStatus === "failed" ? (
            <Notice tone="danger">Open Fitness on Apple Watch and try again.</Notice>
          ) : watchStatus === "delivered" ? (
            <Notice>Open Fitness on Apple Watch within 45 seconds to begin recording.</Notice>
          ) : null}
        </Card>
      ) : null}
      {editingPlan ? (
        <RunPlanEditor
          day={day}
          run={addSession ? undefined : plan.run}
          sessionId={datedSessionId}
          addSession={addSession}
          onClose={closePlan}
        />
      ) : canEdit ? (
        <Button
          label={plan.run ? runCopy.edit : runCopy.schedule}
          tone="secondary"
          onPress={() => setEditingPlan(true)}
        />
      ) : null}

      {!editingPlan ? (
        <Card testID="run-form">
          <AppText textRole="headline" weight="bold" accessibilityRole="header">
            {run ? "Edit your run" : "Record your completed run"}
          </AppText>
          <DateField label="Date" value={values.date} maximum={today} onChange={update("date")} testID="run-date" />
          <NumberField
            label="Duration"
            unit="min"
            value={values.minutes}
            onChangeText={update("minutes")}
            hint="Up to 1,440 minutes."
            testID="run-minutes"
          />
          <NumberField
            label="Distance"
            unit="km"
            value={values.distance}
            onChangeText={update("distance")}
            hint="Up to 500 km."
            testID="run-distance"
          />
          <TextField
            label="Notes"
            value={values.notes}
            onChangeText={update("notes")}
            maxLength={2000}
            multiline
            className="min-h-24"
            textAlignVertical="top"
            testID="run-notes"
          />
          {status ? (
            <Notice
              tone="warning"
              testID="run-conflict"
              action={
                status === "changed" ? (
                  <View className="gap-2">
                    <Button
                      label="Save my changes instead"
                      onPress={() => {
                        const next = savedVersion();
                        if (!next) return;
                        setEditing(next);
                        setChecked(undefined);
                        save(next);
                      }}
                      testID="run-keep-mine"
                    />
                    <Button
                      label="Load saved version"
                      tone="secondary"
                      onPress={() => {
                        const next = savedVersion();
                        setEditing(next);
                        setChecked(undefined);
                        setValues(runForm(next?.data, next?.data.date ?? day, today));
                        setError("");
                      }}
                      testID="run-use-saved"
                    />
                  </View>
                ) : (
                  <Button label="Save my changes as a new run" onPress={() => save(undefined)} testID="run-save-new" />
                )
              }
            >
              {status === "changed"
                ? `This run changed on another device after you opened it. Saved version: ${saved ? runSummary(saved) : "unknown"}. Your changes are still in the form.`
                : "This run was removed on another device. Your changes are still in the form."}
            </Notice>
          ) : null}
          <Button
            label={run ? "Save run changes" : "Save run"}
            disabled={Boolean(status)}
            onPress={() => save(editing)}
            testID="save-run"
          />
          {error ? (
            <Notice tone="danger" testID="run-error">
              {error}
            </Notice>
          ) : null}
        </Card>
      ) : null}
    </Screen>
  );
}
