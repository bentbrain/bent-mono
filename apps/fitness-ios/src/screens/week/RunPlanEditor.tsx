import { useState } from "react";
import { View } from "react-native";
import { sameData, settingsId } from "@bent/fitness-contracts/domain";
import {
  blankRunStep,
  duplicateRunStep,
  moveRunStep,
  parseRunPlan,
  runCopy,
  runDraft,
  runWeekday,
} from "@bent/fitness-contracts/running";
import type { RunStepDraft, StructuredRun } from "@bent/fitness-contracts/running";
import { saveRunPlan } from "@bent/fitness-contracts/week";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { Button } from "../../ui/Button";
import { Field, NumberField, Segmented, TextField } from "../../ui/Form";
import { Card, Notice } from "../../ui/Layout";
import { AppText } from "../../ui/Text";

export function RunPlanEditor({ day, run, onClose }: { day: string; run?: StructuredRun; onClose: () => void }) {
  const { settings, sync, today } = useConfiguredAccount();
  const [origin] = useState(() => sync.latest(settingsId));
  const weekday = runWeekday(day);
  const weekly = weekday && settings.weeklyRuns?.[weekday];
  const dated = settings.dayPlans?.[day]?.run;
  const [repeat, setRepeat] = useState(Boolean(weekly && !settings.dayPlans?.[day]));
  const [draft, setDraft] = useState(() => runDraft(run ?? weekly));
  const [error, setError] = useState("");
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
    const result = saveRunPlan(latest.data, day, today, sync.records, repeat, plan);
    if ("error" in result) setError(result.error);
    else if (sync.put(result.settings, settingsId, origin.revision)) onClose();
    else setError(runCopy.failed);
  }
  return (
    <Card>
      <AppText textRole="headline" weight="bold" accessibilityRole="header">
        {runCopy.edit}
      </AppText>
      <TextField
        label={runCopy.name}
        maxLength={160}
        value={draft.name}
        onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
      />
      <Field label={runCopy.frequency}>
        <Segmented
          label={runCopy.frequency}
          value={repeat ? "weekly" : "once"}
          options={[
            { value: "once", label: runCopy.once },
            { value: "weekly", label: runCopy.repeating },
          ]}
          onChange={(value) => setRepeat(value === "weekly")}
        />
      </Field>
      <AppText textRole="footnote" tone="secondary">
        {runCopy.optionalPace}
      </AppText>
      {draft.steps.map((step, index) => (
        <View key={step.id} className="gap-3 border-t border-border pt-3">
          <AppText textRole="headline" accessibilityRole="header">
            Step {index + 1}
          </AppText>
          <TextField
            label={runCopy.stepName}
            value={step.name}
            maxLength={80}
            onChangeText={(name) => update(index, { name })}
          />
          <Field label={runCopy.stepTarget}>
            <Segmented
              label={runCopy.stepTarget}
              value={step.metric}
              options={[
                { value: "time", label: "Time" },
                { value: "distance", label: "Distance" },
              ]}
              onChange={(metric) => update(index, { metric, target: "" })}
            />
          </Field>
          <NumberField
            label={step.metric === "time" ? runCopy.seconds : runCopy.metres}
            integer
            value={step.target}
            onChangeText={(target) => update(index, { target })}
          />
          <TextField
            label={runCopy.fasterPace}
            value={step.fast}
            placeholder="4:45"
            onChangeText={(fast) => update(index, { fast })}
          />
          <TextField
            label={runCopy.slowerPace}
            value={step.slow}
            placeholder="5:00"
            onChangeText={(slow) => update(index, { slow })}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={runCopy.up}
              tone="secondary"
              size="compact"
              disabled={index === 0}
              onPress={() => setDraft((current) => ({ ...current, steps: moveRunStep(current.steps, index, -1) }))}
            />
            <Button
              label={runCopy.down}
              tone="secondary"
              size="compact"
              disabled={index + 1 === draft.steps.length}
              onPress={() => setDraft((current) => ({ ...current, steps: moveRunStep(current.steps, index, 1) }))}
            />
            <Button
              label={runCopy.duplicate}
              tone="secondary"
              size="compact"
              disabled={draft.steps.length >= 40}
              onPress={() =>
                setDraft((current) => ({
                  ...current,
                  steps: duplicateRunStep(current.steps, index),
                }))
              }
            />
            <Button
              label={runCopy.remove}
              tone="secondary"
              size="compact"
              disabled={draft.steps.length <= 1}
              onPress={() =>
                setDraft((current) => ({ ...current, steps: current.steps.filter((_, i) => i !== index) }))
              }
            />
          </View>
        </View>
      ))}
      <Button
        label={runCopy.add}
        tone="secondary"
        disabled={draft.steps.length >= 40}
        onPress={() => setDraft((current) => ({ ...current, steps: [...current.steps, blankRunStep()] }))}
      />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button
        label={runCopy.save}
        onPress={() => {
          const result = parseRunPlan(draft.name, draft.steps);
          if (result.run) save(result.run);
          else setError(result.error);
        }}
      />
      {(repeat ? weekly : dated) ? <Button label={runCopy.clear} tone="secondary" onPress={() => save(null)} /> : null}
      <Button label="Cancel" tone="secondary" onPress={onClose} />
    </Card>
  );
}
