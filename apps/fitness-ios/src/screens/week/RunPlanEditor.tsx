import { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import type { TextInputInstance } from "react-native";
import { sameData, settingsId } from "@bent/fitness-contracts/domain";
import {
  blankRunStep,
  duplicateRunStep,
  formatRunSummaryStats,
  maximumRunSteps,
  moveRunStep,
  parseRunPlan,
  runCopy,
  runDraft,
  runTimelineFromDraft,
  runWeekday,
} from "@bent/fitness-contracts/running";
import type { RunStepDraft, StructuredRun } from "@bent/fitness-contracts/running";
import { saveExtraSession, saveRunPlan } from "@bent/fitness-contracts/week";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Button } from "../../ui/Button";
import { Field, NumberField, Segmented, TextField } from "../../ui/Form";
import { Card, Notice } from "../../ui/Layout";
import { AppText } from "../../ui/Text";
import { shape } from "../../ui/typography";
import { RunTimelineBar } from "./RunTimeline";

export function RunPlanEditor({
  day,
  run,
  sessionId,
  addSession,
  onClose,
}: {
  day: string;
  run?: StructuredRun;
  sessionId?: string;
  addSession?: boolean;
  onClose: () => void;
}) {
  const { settings, sync, today } = useConfiguredAccount();
  const [origin] = useState(() => sync.latest(settingsId));
  const weekday = runWeekday(day);
  const datedSession = Boolean(sessionId || addSession);
  const weekly = !datedSession && weekday && settings.weeklyRuns?.[weekday];
  const dated = settings.dayPlans?.[day]?.run;
  const [repeat, setRepeat] = useState(Boolean(weekly && !settings.dayPlans?.[day]));
  const [draft, setDraft] = useState(() => runDraft(run ?? (weekly || undefined)));
  const [error, setError] = useState("");
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const stepInputs = useRef<Record<string, TextInputInstance | null>>({});
  const preview = useMemo(
    () => runTimelineFromDraft(draft.name, draft.steps, draft.distance),
    [draft.name, draft.steps, draft.distance],
  );
  const previewStats = preview ? formatRunSummaryStats(preview.timeline) : "";
  function update(index: number, patch: Partial<RunStepDraft>) {
    setDraft((current) => ({
      ...current,
      steps: current.steps.map((step, i) => (i === index ? { ...step, ...patch } : step)),
    }));
  }
  function save(plan: StructuredRun | null) {
    const latest = sync.latest(settingsId);
    if (
      !origin ||
      latest?.revision !== origin.revision ||
      latest.data?.kind !== "settings" ||
      !sameData(latest.data, origin.data)
    ) {
      setError(runCopy.conflict);
      return;
    }
    const result = sessionId
      ? saveExtraSession(latest.data, day, today, sync.records, { id: sessionId, run: plan })
      : addSession && plan
        ? saveExtraSession(latest.data, day, today, sync.records, {
            add: { id: crypto.randomUUID(), type: "run", run: plan },
          })
        : saveRunPlan(latest.data, day, today, sync.records, repeat, plan);
    if ("error" in result) setError(result.error);
    else if (sync.put(result.settings, settingsId, origin.revision)) onClose();
    else setError(runCopy.failed);
  }
  return (
    <Card>
      <AppText textRole="headline" weight="bold" accessibilityRole="header">
        {run ? runCopy.edit : runCopy.schedule}
      </AppText>
      {preview ? (
        <View className="gap-2 bg-card-alt p-3" style={{ borderRadius: shape.control, borderCurve: "continuous" }}>
          <View className="flex-row items-center justify-between gap-2">
            <AppText textRole="caption" weight="semibold" tone="muted" className="uppercase">
              Live preview
            </AppText>
            {previewStats ? (
              <AppText textRole="caption" tone="muted">
                {previewStats}
              </AppText>
            ) : null}
          </View>
          <RunTimelineBar
            timeline={preview.timeline}
            showFormula
            onSelectStep={(segmentIndex) => {
              const draftIndex = preview.stepMap[segmentIndex];
              const target = draftIndex !== undefined ? draft.steps[draftIndex] : undefined;
              if (target) {
                setSelectedStepId(target.id);
                stepInputs.current[target.id]?.focus();
              }
            }}
          />
        </View>
      ) : null}
      <TextField
        label={runCopy.name}
        maxLength={160}
        value={draft.name}
        onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
      />
      {!datedSession ? (
        <Field label={runCopy.frequency}>
          <Segmented
            label={runCopy.frequency}
            value={repeat ? "weekly" : "once"}
            options={[
              { value: "once", label: runCopy.once },
              { value: "weekly", label: runCopy.weekly(weekday) },
            ]}
            onChange={(value) => setRepeat(value === "weekly")}
          />
        </Field>
      ) : null}
      <NumberField
        label={runCopy.distance}
        hint={runCopy.distanceHelp}
        value={draft.distance}
        onChangeText={(distance) => setDraft((current) => ({ ...current, distance }))}
      />
      <AppText textRole="footnote" tone="secondary">
        {runCopy.optionalPace}
      </AppText>
      {draft.steps.map((step, index) => {
        const label = `Step ${index + 1}`;
        const targetLabel = step.metric === "time" ? runCopy.seconds : runCopy.metres;
        return (
          <View
            key={step.id}
            className={
              selectedStepId === step.id
                ? "gap-3 rounded-xl border border-primary p-3"
                : "gap-3 border-t border-border pt-3"
            }
          >
            <AppText textRole="headline" accessibilityRole="header">
              {label}
            </AppText>
            <TextField
              inputRef={(node) => {
                stepInputs.current[step.id] = node;
              }}
              label={runCopy.stepName}
              accessibilityLabel={`${runCopy.stepName}, ${label}`}
              value={step.name}
              maxLength={80}
              onFocus={() => setSelectedStepId(step.id)}
              onChangeText={(name) => update(index, { name })}
            />
            <Field label={runCopy.stepTarget}>
              <Segmented
                label={`${runCopy.stepTarget}, ${label}`}
                value={step.metric}
                options={[
                  { value: "time", label: "Time" },
                  { value: "distance", label: "Distance" },
                ]}
                onChange={(metric) => update(index, { metric, target: "" })}
              />
            </Field>
            <NumberField
              label={targetLabel}
              accessibilityLabel={`${targetLabel}, ${label}`}
              integer
              value={step.target}
              onChangeText={(target) => update(index, { target })}
            />
            <TextField
              label={runCopy.fasterPace}
              accessibilityLabel={`${runCopy.fasterPace}, ${label}`}
              keyboardType="numbers-and-punctuation"
              autoCorrect={false}
              autoCapitalize="none"
              value={step.fast}
              placeholder="4:45"
              onChangeText={(fast) => update(index, { fast })}
            />
            <TextField
              label={runCopy.slowerPace}
              accessibilityLabel={`${runCopy.slowerPace}, ${label}`}
              keyboardType="numbers-and-punctuation"
              autoCorrect={false}
              autoCapitalize="none"
              value={step.slow}
              placeholder="5:00"
              onChangeText={(slow) => update(index, { slow })}
            />
            <View className="flex-row flex-wrap gap-2">
              <Button
                label={runCopy.up}
                accessibilityLabel={`${runCopy.up}, ${label}`}
                tone="secondary"
                size="compact"
                disabled={index === 0}
                onPress={() => setDraft((current) => ({ ...current, steps: moveRunStep(current.steps, index, -1) }))}
              />
              <Button
                label={runCopy.down}
                accessibilityLabel={`${runCopy.down}, ${label}`}
                tone="secondary"
                size="compact"
                disabled={index + 1 === draft.steps.length}
                onPress={() => setDraft((current) => ({ ...current, steps: moveRunStep(current.steps, index, 1) }))}
              />
              <Button
                label={runCopy.duplicate}
                accessibilityLabel={`${runCopy.duplicate}, ${label}`}
                tone="secondary"
                size="compact"
                disabled={draft.steps.length >= maximumRunSteps}
                onPress={() =>
                  setDraft((current) => ({
                    ...current,
                    steps: duplicateRunStep(current.steps, index),
                  }))
                }
              />
              <Button
                label={runCopy.remove}
                accessibilityLabel={`${runCopy.remove}, ${label}`}
                tone="secondary"
                size="compact"
                disabled={draft.steps.length <= 1}
                onPress={() =>
                  setDraft((current) => ({ ...current, steps: current.steps.filter((_, i) => i !== index) }))
                }
              />
            </View>
          </View>
        );
      })}
      <Button
        label={runCopy.add}
        tone="secondary"
        disabled={draft.steps.length >= maximumRunSteps}
        onPress={() => setDraft((current) => ({ ...current, steps: [...current.steps, blankRunStep()] }))}
      />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button
        label={runCopy.save}
        onPress={() => {
          const result = parseRunPlan(draft.name, draft.steps, draft.distance);
          if (result.run) save(result.run);
          else setError(result.error);
        }}
      />
      {!datedSession && (repeat ? weekly : dated) ? (
        <Button label={repeat ? runCopy.clear : runCopy.reset} tone="secondary" onPress={() => save(null)} />
      ) : null}
      <Button label="Cancel" tone="secondary" onPress={onClose} />
    </Card>
  );
}
