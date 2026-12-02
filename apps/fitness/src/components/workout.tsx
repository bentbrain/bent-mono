import {
  legacyWorkoutInputKey,
  workoutInputKey,
  workoutRestKey,
} from "../storage-keys";
import { timerKet } from "@bent/fitness-contracts/ket";
import { Ket } from "./ket";
import { useEffect, useRef, useState } from "react";
import { Button, Toggle } from "@bent/ui/sdk/button";
import { Checkbox, Field, FieldLabel, Textarea } from "@bent/ui/sdk/field";
import { Input } from "@ui-sdk/react/input";
import {
  displayLoad,
  formatDate,
  lastExercise,
  loadNote,
  loadWording,
  progression,
  setResult,
} from "@bent/fitness-contracts/domain";
import type {
  RecordEntry,
  Settings,
  Workout,
} from "@bent/fitness-contracts/domain";
import { useAccount } from "./account-context";
import type { Sync } from "../sync";
import { ExerciseHelp, prescriptionText } from "./exercises";
import {
  elapsedSeconds,
  formatDuration,
  parseRestOverride,
  prescribedRestLabel,
  remainingRest,
  restChoices,
  restDurationForSet,
  suggestedRest,
} from "@bent/fitness-contracts/timing";
import { agentMovedFocus, plainName, useAgentCheck } from "./agent-hooks";
import { fits, Hidden, SelectField } from "./fields";
import { fieldKey, setKeys, useWorkoutInputs } from "./workout-inputs";
import type { NumberField, WorkoutInputs } from "./workout-inputs";
import { ConfirmButton } from "./confirm";
import { Disclosure } from "@bent/ui/sdk/disclosure";
import { editStatus, seenTarget } from "./record-edit";

type SetEntry = Workout["exercises"][number]["sets"][number];
const restNoticeSeconds = 10 * 60;

export function WorkoutEditor({
  entry,
  settings,
  sync,
  onFinish,
  onDiscard,
}: {
  entry: RecordEntry & { data: Workout };
  settings: Settings;
  sync: Sync;
  onFinish: () => void;
  onDiscard: () => void;
}) {
  const workout = entry.data;
  // The revision of the draft this render shows.
  const draftRevision = entry.revision;
  const { owner, setInputPending } = useAccount();
  const inputs = useWorkoutInputs({
    workout,
    units: settings.units,
    storageKey: workoutInputKey(owner, entry.id),
    legacyStorageKey: legacyWorkoutInputKey(owner, entry.id),
    save: (next) => sync.put(next, entry.id),
  });
  const typedHere = inputs.typedOnDevice();
  useEffect(() => {
    setInputPending(inputs.pending);
  }, [inputs.pending, setInputPending]);
  useEffect(() => () => setInputPending(false), [setInputPending]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const rest = remainingRest(workout.restUntil, now);
  const elapsed = elapsedSeconds(workout.startedAt, now);
  const runningDeadline = useRef<number | null>(null);
  const [endedDeadline, setEndedDeadline] = useState<number | null>(null);
  useEffect(() => {
    if (rest > 0) runningDeadline.current = workout.restUntil;
    else if (
      workout.restUntil !== null &&
      runningDeadline.current === workout.restUntil
    ) {
      runningDeadline.current = null;
      setEndedDeadline(workout.restUntil);
      navigator.vibrate?.([200, 100, 200]);
    }
  }, [rest, workout.restUntil]);
  const restDone =
    endedDeadline !== null &&
    endedDeadline === workout.restUntil &&
    now - endedDeadline < restNoticeSeconds * 1000;
  const sets = workout.exercises.flatMap((exercise) =>
    exercise.sets.map((set, index) => ({
      set,
      index,
      name: exercise.prescription.name,
    })),
  );
  const nextSet = sets.find((item) => !item.set.done && !item.set.skipped);
  const completed = sets.filter((item) => item.set.done).length;
  const skipped = sets.filter((item) => item.set.skipped).length;
  const restStorageKey = workoutRestKey(owner, entry.id);
  const [restOverride, setRestOverride] = useState<number | null>(() => {
    try {
      return parseRestOverride(window.localStorage.getItem(restStorageKey));
    } catch {
      return null;
    }
  });
  useEffect(() => {
    const read = () => {
      try {
        setRestOverride(
          parseRestOverride(window.localStorage.getItem(restStorageKey)),
        );
      } catch {
        setRestOverride(null);
      }
    };
    read();
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === restStorageKey) read();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [restStorageKey]);
  const prescribedRest = suggestedRest(workout);
  const restDuration = restOverride ?? prescribedRest;
  const restOptions = restChoices(workout, restOverride);
  function clearRestOverride() {
    setRestOverride(null);
    try {
      window.localStorage.removeItem(restStorageKey);
    } catch {
      // Ignore unavailable device storage.
    }
  }
  function setRest(restUntil: number | null, source?: string) {
    setNow(Date.now());
    const saved = inputs.commit({
      keys: [],
      change: (current) => ({ ...current, restUntil }),
      place: "timer",
    });
    // A person sees why on the page; an agent's press fails.
    if (!saved && source === "agent")
      throw new Error(`The rest timer didn't change. ${inputs.failure()}`);
  }
  function setRestLength(seconds: number) {
    setRestOverride(seconds);
    try {
      window.localStorage.setItem(restStorageKey, String(seconds));
    } catch {
      // Keep the override for this session when device storage is unavailable.
    }
  }
  const history = sync.records.filter((record) => record.id !== entry.id);
  return (
    <section data-feedback-redact data-feedback-private>
      <div className="session-head">
        <div>
          <p className="eyebrow">In progress · {formatDate(workout.date)}</p>
          <h1>{workout.name}</h1>
        </div>
        <strong className="set-count">
          {completed}/{sets.length} sets done
          {skipped > 0 && <small> · {skipped} skipped</small>}
        </strong>
      </div>
      <div className={`workout-timing ${restDone ? "rest-finished" : ""}`}>
        <div className="timing-row">
          <Ket
            expression={timerKet(rest > 0, restDone)}
            size={36}
            appearance="dark"
          />
          <div role="timer" aria-label="Workout elapsed time">
            <span>Elapsed</span> <strong>{formatDuration(elapsed)}</strong>
          </div>
          <div role="timer" aria-label="Rest timer">
            <span>Rest</span>{" "}
            <strong>
              {rest > 0
                ? formatDuration(rest)
                : restDone
                  ? "Rest done"
                  : "Not running"}
            </strong>
          </div>
          {rest > 0 && (
            <Button
              appearance="ghost"
              onClick={(_event, details) => setRest(null, details.source)}
            >
              Skip rest
            </Button>
          )}
        </div>
        <div className="session-progress" aria-hidden="true">
          <span
            style={{
              width: `${((completed + skipped) / sets.length) * 100}%`,
            }}
          />
        </div>
        <p className="rest-announcement" role="status">
          {restDone
            ? `Rest done.${nextSet ? ` Next: ${nextSet.name}, set ${nextSet.index + 1}.` : " Every set is handled."}`
            : ""}
        </p>
        {inputs.message?.place === "timer" && (
          <p className="timer-error" role="alert">
            {inputs.message.text}
          </p>
        )}
      </div>
      <Disclosure className="rest-controls" summary="Rest controls">
        <div className="timer-actions">
          <SelectField
            label="Rest length"
            required
            items={[
              {
                value: "prescribed",
                label: prescribedRestLabel(prescribedRest),
              },
              ...restOptions.map((seconds) => ({
                value: String(seconds),
                label: formatDuration(seconds),
              })),
            ]}
            value={restOverride === null ? "prescribed" : String(restOverride)}
            onValueChange={(value) => {
              if (value === "prescribed") {
                clearRestOverride();
                return;
              }
              const seconds = Number(value);
              // Only an offered length; a blank one would make a 0:00 rest.
              if (value && restOptions.includes(seconds))
                setRestLength(seconds);
            }}
          />
          <Button
            appearance="ghost"
            onClick={(_event, details) =>
              setRest(Date.now() + restDuration * 1000, details.source)
            }
          >
            Start new {formatDuration(restDuration)} rest
          </Button>
        </div>
        <p>
          Applies to sets marked Done in this workout on this device. Rest
          starts when you mark a set Done.
        </p>
      </Disclosure>
      <p className="session-guidance">
        Warm up for 5 minutes, then do light practice sets. Keep 2–3 reps in
        reserve.{" "}
        {loadNote(
          workout.exercises.map((exercise) => exercise.prescription),
          settings.units,
        )}{" "}
        Each side has its own reps.
      </p>
      <InputNotices inputs={inputs} />
      <ExerciseList
        workout={workout}
        settings={settings}
        inputs={inputs}
        history={history}
        startRest
        restOverride={restOverride}
      />
      <NotesField inputs={inputs} />
      <div className="finish-bar">
        {inputs.message?.place === "finish" && (
          <p role="alert">{inputs.message.text}</p>
        )}
        <Button
          appearance="primary"
          disabled={nextSet !== undefined}
          onClick={(_event, details) => {
            if (
              inputs.commit({
                change: (current) => ({
                  ...current,
                  finishedAt: new Date().toISOString(),
                  restUntil: null,
                }),
              })
            )
              onFinish();
            // A person sees why next to the fields; an agent's press fails.
            else if (details.source === "agent")
              throw new Error(`The workout didn't finish. ${inputs.failure()}`);
          }}
        >
          Finish workout
        </Button>
        <p className="muted">
          Mark each set Done or Skipped to finish. Skipped sets do not count
          towards a weight increase. Results sync when the save status says
          Saved.
        </p>
      </div>
      <Disclosure summary="Discard this workout">
        <p>This removes the draft. Completed history stays available.</p>
        <ConfirmButton
          appearance="outline"
          question={{
            title: "Discard this workout?",
            description:
              "Discard this unfinished workout and the values typed on this device?",
            confirm: "Discard draft",
          }}
          agentConfirm="Discards this unfinished workout and the values typed on this device"
          // Acts on the draft and typed values the person saw, not ones
          // changed elsewhere, such as values typed in another tab.
          target={`${seenTarget(entry)}:${typedHere}`}
          onConfirm={(source) => {
            if (
              inputs.typedOnDevice() !== typedHere ||
              editStatus(entry, sync.latest(entry.id)) !== "current"
            ) {
              if (source === "agent")
                throw new Error(
                  "The draft changed while the person was deciding, so it wasn't discarded.",
                );
              return;
            }
            if (sync.put(null, entry.id, draftRevision)) {
              // Only the values the person saw; a value typed since stays.
              inputs.clearSeen(typedHere);
              onDiscard();
            } else if (source === "agent")
              throw new Error(
                "The draft wasn't discarded. The save status at the top of the page shows why.",
              );
          }}
        >
          Discard draft
        </ConfirmButton>
      </Disclosure>
    </section>
  );
}

export function InputNotices({ inputs }: { inputs: WorkoutInputs }) {
  return (
    <>
      {/* Always shown, so saving a field never moves the controls below. */}
      <p className="input-help">
        Typed values stay on this device until you leave the set, press Done or
        Skip, or leave this page. Then they save to your account.
      </p>
      {inputs.held.some((key) => !inputs.unconfirmed.includes(key)) && (
        <p className="input-notice" role="alert">
          A highlighted value changed on another device. Your typed value is
          still here. Leave the field to save it, or retype the saved value.
        </p>
      )}
      {inputs.unconfirmed.length > 0 && (
        <p className="input-notice" role="alert">
          A weight typed on this device is waiting for you to check it. Confirm
          it is in {inputs.units}, then leave the set to save it.
        </p>
      )}
      <StorageNotice message={inputs.storageError} />
    </>
  );
}

function StorageNotice({ message }: { message: string }) {
  const [previous, setPrevious] = useState(message);
  useEffect(() => {
    if (message) setPrevious(message);
  }, [message]);
  // Keep the warning's space after recovery so a blur-triggered save cannot
  // move a set button between pointer down and click.
  const text = message || previous;
  return text ? (
    <p
      role={message ? "alert" : undefined}
      aria-hidden={!message}
      style={{ visibility: message ? "visible" : "hidden" }}
    >
      {text}
    </p>
  ) : null;
}

function SetNumber({
  inputs,
  field,
  place,
  label,
  load,
  invalid,
  inputMode,
  max,
  step,
}: {
  inputs: WorkoutInputs;
  field: string;
  place: string;
  label: string;
  /** Weights show two decimal places at most. */
  load: boolean;
  invalid: boolean;
  inputMode: "decimal" | "numeric";
  max: number;
  step: string;
}) {
  const limits = `${label} takes a number from 0 to ${max}${step === "1" ? " in whole numbers" : load ? " with up to two decimal places" : ""}, written like ${step === "1" ? "8" : "12.5"}.`;
  // A value saves as a number, so the agent's text must be how the field
  // will show it, or the step would report the field didn't change.
  const fitsField = (value: unknown): value is string => {
    if (
      typeof value !== "string" ||
      !fits(value, { type: "number", min: 0, max, step, required: true })
    )
      return false;
    const number = Number(value);
    return String(load ? Math.round(number * 100) / 100 : number) === value;
  };
  // An agent never leaves the set, so its value saves straight away.
  const take = (value: unknown) => {
    if (!fitsField(value)) throw new Error(limits);
    if (!inputs.saveNow(field, value, place))
      throw new Error(`${label} didn't save. ${inputs.failure()}`);
  };
  // UI SDK skips a value the field already shows, so those steps are
  // checked here, before the step runs.
  useAgentCheck(label, (action, args) => {
    if (action === "clear") return limits;
    if (action !== "setValue") return undefined;
    if (!fitsField(args[0])) return limits;
    if (args[0] === inputs.typed(field))
      return `${label} already shows ${args[0]}, typed on this device and not saved yet. It saves when the person leaves the set.`;
    return undefined;
  });
  return (
    <Input
      aria-label={label}
      type="number"
      inputMode={inputMode}
      min={0}
      max={max}
      step={step}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${field}-error` : undefined}
      value={inputs.text(field)}
      onValueChange={(next, details) => {
        if (details.source === "agent") take(next);
        else inputs.setText(field, next);
      }}
    />
  );
}

export function NotesField({ inputs }: { inputs: WorkoutInputs }) {
  const limits = "Session notes take text of up to 2,000 characters.";
  // An agent never leaves the field, so its notes save straight away.
  const take = (value: unknown) => {
    if (typeof value !== "string" || value.length > 2000)
      throw new Error(limits);
    if (!inputs.saveNow("notes", value, "notes"))
      throw new Error(`Session notes didn't save. ${inputs.failure()}`);
  };
  // UI SDK skips a value the field already shows, so those steps are
  // checked here, before the step runs.
  useAgentCheck("Session notes", (action, args) => {
    const value = action === "clear" ? "" : args[0];
    if (action !== "clear" && action !== "setValue") return undefined;
    if (typeof value !== "string" || value.length > 2000) return limits;
    if (value === inputs.typed("notes"))
      return `Session notes already show ${value ? "that text" : "nothing"}, typed on this device and not saved yet. They save when the person leaves the field.`;
    return undefined;
  });
  return (
    <Field>
      <FieldLabel>Session notes</FieldLabel>
      <Textarea
        value={inputs.text("notes")}
        maxLength={2000}
        aria-invalid={inputs.held.includes("notes") || undefined}
        onValueChange={(next, details) => {
          if (details.source === "agent") take(next);
          else inputs.setText("notes", next);
        }}
        onBlur={(event) => {
          // Focus an agent moves isn't the person leaving the field.
          if (!agentMovedFocus(event.relatedTarget))
            inputs.commit({ keys: ["notes"], place: "notes" });
        }}
      />
      {inputs.message?.place === "notes" && (
        <span role="alert">{inputs.message.text}</span>
      )}
    </Field>
  );
}

/**
 * Each exercise's name in its set controls' names. When two exercises read
 * the same, every exercise gets its place, and numbered names can't match
 * each other, so each control's name is its own.
 */
export function setNames(workout: Workout) {
  const names = workout.exercises.map((exercise) => exercise.prescription.name);
  const numbered = new Set(names.map(plainName)).size < names.length;
  return names.map((name, index) =>
    numbered ? `${index + 1}. ${name}` : name,
  );
}

export function ExerciseList({
  workout,
  settings,
  inputs,
  history,
  startRest,
  restOverride,
}: {
  workout: Workout;
  settings: Settings;
  inputs: WorkoutInputs;
  /** Earlier workouts for "Last time" and weight advice. */
  history?: RecordEntry[];
  /** Start the rest timer when a set is marked Done. */
  startRest?: boolean;
  /** Custom rest length in seconds chosen for this workout on this device. */
  restOverride?: number | null;
}) {
  const current = startRest
    ? workout.exercises.findIndex((exercise) =>
        exercise.sets.some((set) => !set.done && !set.skipped),
      )
    : -1;
  const exerciseNames = setNames(workout);
  return workout.exercises.map((exercise, ei) => {
    const p = exercise.prescription;
    const previous = history
      ? lastExercise(history, p.id, settings.exerciseLinks, p)
      : undefined;
    const advice = history ? progression(p, previous, settings) : undefined;
    /**
     * Saves a change to a set. A person's change saves the set's typed values
     * too. An agent's change leaves them on the device for the person.
     */
    function act(
      si: number,
      set: SetEntry,
      change: Partial<SetEntry>,
      source?: string,
    ) {
      const agent = source === "agent";
      const saved = inputs.commit({
        keys: agent ? [] : setKeys(ei, si),
        dropInvalid: !agent && change.skipped === true,
        place: `${ei}:${si}`,
        change: (current) => ({
          ...current,
          restUntil:
            startRest && change.done && !set.done
              ? Date.now() + restDurationForSet(p.rest, restOverride) * 1000
              : current.restUntil,
          exercises: current.exercises.map((item, i) =>
            i !== ei
              ? item
              : {
                  ...item,
                  sets: item.sets.map((value, j) =>
                    j === si ? { ...value, ...change } : value,
                  ),
                },
          ),
        }),
      });
      if (agent && !saved)
        throw new Error(
          `${p.name} set ${si + 1} didn't save. ${inputs.failure()}`,
        );
    }
    function numberInput(
      si: number,
      field: NumberField,
      label: string,
      attributes: {
        inputMode: "decimal" | "numeric";
        max: number;
        step: string;
      },
    ) {
      const key = fieldKey(ei, si, field);
      const invalid =
        Boolean(inputs.errors[key]) ||
        inputs.held.includes(key) ||
        inputs.unconfirmed.includes(key);
      return (
        <SetNumber
          inputs={inputs}
          field={key}
          place={`${ei}:${si}`}
          label={label}
          load={field === "loadKg"}
          invalid={invalid}
          {...attributes}
        />
      );
    }
    return (
      <article
        className={`exercise${ei === current ? " is-current" : ""}`}
        key={ei}
      >
        <div className="exercise-title">
          <span className="number">{String(ei + 1).padStart(2, "0")}</span>
          <div>
            <h3>
              {p.name}
              {ei === current && <span className="current-tag">Current</span>}
            </h3>
            <p>{prescriptionText(p)}</p>
          </div>
          <ExerciseHelp id={p.id} prescription={p} />
        </div>
        {history && (
          <p className="previous">
            Last time:{" "}
            {previous
              ? previous.sets
                  .map((s) =>
                    setResult(s, previous.prescription, settings.units),
                  )
                  .join(" · ")
              : "Your first recorded session"}
          </p>
        )}
        {advice && <p className="suggestion">{advice.text}</p>}
        <div className="sets">
          {exercise.sets.map((set, si) => {
            const name = `${exerciseNames[ei]} set ${si + 1}`;
            const problems = setKeys(ei, si).flatMap((key) =>
              inputs.errors[key] ? [{ key, text: inputs.errors[key] }] : [],
            );
            return (
              <div
                className={`set ${set.done ? "is-done" : ""} ${set.skipped ? "is-skipped" : ""}`}
                key={si}
                onBlur={(event) => {
                  const next = event.relatedTarget;
                  if (
                    (next instanceof Node &&
                      event.currentTarget.contains(next)) ||
                    // Focus an agent moves isn't the person leaving the set.
                    agentMovedFocus(next)
                  )
                    return;
                  inputs.commit({
                    keys: setKeys(ei, si),
                    place: `${ei}:${si}`,
                  });
                }}
              >
                <span className="set-index">{si + 1}</span>
                {loadWording(p, settings.units).weighed && (
                  <label>
                    <span>{loadWording(p, settings.units).heading}</span>
                    {numberInput(
                      si,
                      "loadKg",
                      `${name} weight, ${loadWording(p, settings.units).unit}`,
                      {
                        inputMode: "decimal",
                        max: Math.floor(displayLoad(1000, settings.units)),
                        step: "any",
                      },
                    )}
                  </label>
                )}
                <label>
                  <span>
                    {p.mode === "seconds"
                      ? p.side
                        ? "Left seconds"
                        : "Seconds"
                      : p.side
                        ? "Left reps"
                        : "Reps"}
                  </span>
                  {numberInput(
                    si,
                    "value",
                    `${name} ${p.mode === "seconds" ? "seconds" : "reps"}`,
                    {
                      inputMode: p.mode === "seconds" ? "decimal" : "numeric",
                      max: 600,
                      step: p.mode === "seconds" ? "any" : "1",
                    },
                  )}
                </label>
                {p.side && (
                  <label>
                    <span>
                      {p.mode === "seconds" ? "Right seconds" : "Right reps"}
                    </span>
                    {numberInput(
                      si,
                      "right",
                      `${name} right ${p.mode === "seconds" ? "seconds" : "reps"}`,
                      {
                        inputMode: p.mode === "seconds" ? "decimal" : "numeric",
                        max: 600,
                        step: p.mode === "seconds" ? "any" : "1",
                      },
                    )}
                  </label>
                )}
                {p.mode === "reps" && (
                  <label className="reserve">
                    <span>Reps left</span>
                    {/* Read as "Reps left, …" like its label, and apart from the
                        set's reps field, whose name this would otherwise hold. */}
                    {numberInput(si, "rir", `Reps left, ${name}`, {
                      inputMode: "numeric",
                      max: 10,
                      step: "1",
                    })}
                  </label>
                )}
                <div className="set-actions">
                  <Checkbox
                    className="check-form"
                    label={
                      <>
                        Controlled<Hidden>{name}</Hidden>
                      </>
                    }
                    checked={set.controlled}
                    onCheckedChange={(controlled, details) =>
                      act(si, set, { controlled }, details.source)
                    }
                  />
                  <Toggle
                    appearance={set.done ? "primary" : "outline"}
                    aria-label={`${name} ${set.done ? "completed" : "complete"}`}
                    pressed={set.done}
                    onPressedChange={(done, details) =>
                      act(si, set, { done, skipped: false }, details.source)
                    }
                  >
                    {set.done ? "✓ Done" : "Done"}
                  </Toggle>
                  <Toggle
                    appearance="ghost"
                    aria-label={`${name} ${set.skipped ? "skipped" : "skip"}`}
                    pressed={set.skipped}
                    onPressedChange={(skipped, details) =>
                      act(si, set, { skipped, done: false }, details.source)
                    }
                  >
                    {set.skipped ? "Skipped" : "Skip"}
                  </Toggle>
                </div>
                {problems.map((problem) => (
                  <p
                    className="set-error"
                    id={`${problem.key}-error`}
                    key={problem.key}
                    role="alert"
                  >
                    {problem.text}
                  </p>
                ))}
                {setKeys(ei, si).some((key) =>
                  inputs.unconfirmed.includes(key),
                ) ? (
                  <p className="set-error">
                    Check this weight is in {settings.units}, then leave the set
                    to save it.
                  </p>
                ) : (
                  inputs.held.some((key) => setKeys(ei, si).includes(key)) && (
                    <p className="set-error">
                      Saved on another device since you typed here.
                    </p>
                  )
                )}
                {inputs.message?.place === `${ei}:${si}` && (
                  <p className="set-error" role="alert">
                    {inputs.message.text}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </article>
    );
  });
}
