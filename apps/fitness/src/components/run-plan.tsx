import { useState } from "react";
import { Button } from "@bent/ui/sdk/button";
import { sameData, settingsId } from "@bent/fitness-contracts/domain";
import {
  blankRunStep,
  duplicateRunStep,
  moveRunStep,
  parseRunPlan,
  runCopy,
  runDraft,
  runStepDetail,
  runWeekday,
} from "@bent/fitness-contracts/running";
import type {
  RunStepDraft,
  StructuredRun,
} from "@bent/fitness-contracts/running";
import { saveRunPlan } from "@bent/fitness-contracts/week";
import { useAccount } from "./account-context";
import { ChoiceField, TextField } from "./fields";

export function RunSteps({ run }: { run: StructuredRun }) {
  return (
    <ol className="steps">
      {run.steps.map((step, index) => (
        <li key={index}>
          <strong>{step.name}</strong> · {runStepDetail(step)}
        </li>
      ))}
    </ol>
  );
}

export function RunPlanEditor({
  day,
  run,
  onClose,
}: {
  day: string;
  run?: StructuredRun;
  onClose: () => void;
}) {
  const { settings, sync, today } = useAccount();
  const [origin] = useState(() => sync.latest(settingsId));
  const weekday = runWeekday(day);
  const weekly = weekday && settings.weeklyRuns?.[weekday];
  const dated = settings.dayPlans?.[day]?.run;
  const [repeat, setRepeat] = useState(
    Boolean(weekly && !settings.dayPlans?.[day]),
  );
  const [draft, setDraft] = useState(() => runDraft(run ?? weekly));
  const [error, setError] = useState("");
  function update(index: number, patch: Partial<RunStepDraft>) {
    setDraft((current) => ({
      ...current,
      steps: current.steps.map((step, i) =>
        i === index ? { ...step, ...patch } : step,
      ),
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
    const result = saveRunPlan(
      latest.data,
      day,
      today,
      sync.records,
      repeat,
      plan,
    );
    if ("error" in result) setError(result.error);
    else if (sync.put(result.settings, settingsId, origin.revision)) onClose();
    else setError(runCopy.failed);
  }
  return (
    <form
      className="card form-grid run-plan-editor"
      onSubmit={(event) => {
        event.preventDefault();
        const result = parseRunPlan(draft.name, draft.steps);
        if (result.run) save(result.run);
        else setError(result.error);
      }}
    >
      <h2>{runCopy.edit}</h2>
      <TextField
        label={runCopy.name}
        required
        maxLength={160}
        value={draft.name}
        onValueChange={(name) => setDraft((current) => ({ ...current, name }))}
      />
      <ChoiceField
        label={runCopy.frequency}
        value={repeat ? "weekly" : "once"}
        items={[
          { value: "once", label: runCopy.once },
          { value: "weekly", label: runCopy.repeating },
        ]}
        onValueChange={(value) => setRepeat(value === "weekly")}
      />
      <p className="subtitle">{runCopy.optionalPace}</p>
      {draft.steps.map((step, index) => (
        <fieldset className="form-grid run-step-editor" key={step.id}>
          <legend>Step {index + 1}</legend>
          <TextField
            label={runCopy.stepName}
            value={step.name}
            required
            maxLength={80}
            onValueChange={(name) => update(index, { name })}
          />
          <ChoiceField
            label={runCopy.stepTarget}
            value={step.metric}
            items={[
              { value: "time", label: "Time" },
              { value: "distance", label: "Distance" },
            ]}
            onValueChange={(metric) => {
              if (metric === "time" || metric === "distance")
                update(index, { metric, target: "" });
            }}
          />
          <TextField
            label={step.metric === "time" ? runCopy.seconds : runCopy.metres}
            type="number"
            min={1}
            max={step.metric === "time" ? 14400 : 50000}
            required
            value={step.target}
            onValueChange={(target) => update(index, { target })}
          />
          <TextField
            label={runCopy.fasterPace}
            value={step.fast}
            placeholder="4:45"
            onValueChange={(fast) => update(index, { fast })}
          />
          <TextField
            label={runCopy.slowerPace}
            value={step.slow}
            placeholder="5:00"
            onValueChange={(slow) => update(index, { slow })}
          />
          <div className="now-actions">
            <Button
              type="button"
              appearance="outline"
              disabled={index === 0}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  steps: moveRunStep(current.steps, index, -1),
                }))
              }
            >
              {runCopy.up}
            </Button>
            <Button
              type="button"
              appearance="outline"
              disabled={index + 1 === draft.steps.length}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  steps: moveRunStep(current.steps, index, 1),
                }))
              }
            >
              {runCopy.down}
            </Button>
            <Button
              type="button"
              appearance="outline"
              disabled={draft.steps.length >= 40}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  steps: duplicateRunStep(current.steps, index),
                }))
              }
            >
              {runCopy.duplicate}
            </Button>
            <Button
              type="button"
              appearance="outline"
              disabled={draft.steps.length <= 1}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  steps: current.steps.filter((_, i) => i !== index),
                }))
              }
            >
              {runCopy.remove}
            </Button>
          </div>
        </fieldset>
      ))}
      <div className="now-actions">
        <Button
          type="button"
          appearance="outline"
          disabled={draft.steps.length >= 40}
          onClick={() =>
            setDraft((current) => ({
              ...current,
              steps: [...current.steps, blankRunStep()],
            }))
          }
        >
          {runCopy.add}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="now-actions">
        <Button type="submit" appearance="primary">
          {runCopy.save}
        </Button>
        {(repeat ? weekly : dated) && (
          <Button type="button" appearance="outline" onClick={() => save(null)}>
            {runCopy.clear}
          </Button>
        )}
        <Button type="button" appearance="outline" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
