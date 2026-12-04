import {
  legacyWorkoutInputKey,
  workoutInputKey,
  workoutRestKey,
} from "../storage-keys";
import { timerKet } from "@bent/fitness-contracts/ket";
import { Ket } from "./ket";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { cn } from "@bent/ui/utils";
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
  applySetChange,
  elapsedSeconds,
  formatDuration,
  parseRestOverride,
  prescribedRestLabel,
  remainingRest,
  restChoices,
  suggestedRest,
} from "@bent/fitness-contracts/timing";
import { agentMovedFocus, plainName, useAgentCheck } from "./agent-hooks";
import { fits, Hidden, SelectField } from "./fields";
import { fieldKey, setKeys, useWorkoutInputs } from "./workout-inputs";
import type { NumberField, WorkoutInputs } from "./workout-inputs";
import { ConfirmButton } from "./confirm";
import { Disclosure } from "@bent/ui/sdk/disclosure";
import { editStatus, seenTarget } from "./record-edit";
import { Badge } from "./ui/badge";
import { Card } from "./ui/card";
import { Page, PageHeader, PageTitle } from "./ui/page";
import { ProgressBar } from "./ui/progress-bar";

type SetEntry = Workout["exercises"][number]["sets"][number];
const restNoticeSeconds = 10 * 60;

export function WorkoutEditor({
  entry,
  settings,
  sync,
  onFinish,
  onDiscard,
  back,
}: {
  entry: RecordEntry & { data: Workout };
  settings: Settings;
  sync: Sync;
  onFinish: () => void;
  onDiscard: () => void;
  /** The link back to the week, above the title. */
  back?: ReactNode;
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
    <Page className="gap-4" data-feedback-redact data-feedback-private>
      <PageHeader>
        <div className="grid gap-2">
          {back}
          <PageTitle eyebrow={`In progress · ${formatDate(workout.date)}`}>
            {workout.name}
          </PageTitle>
        </div>
      </PageHeader>
      <div
        data-slot="workout-timing"
        data-state={restDone ? "rest-finished" : undefined}
        className="sticky top-[calc(var(--header)+env(safe-area-inset-top)+0.5rem)] z-15 grid gap-2 rounded-lg border border-ink-border bg-ink py-2.5 pr-3 pl-4 text-ink-foreground shadow-lift transition-colors data-[state=rest-finished]:border-done-border data-[state=rest-finished]:bg-done-soft data-[state=rest-finished]:text-foreground [&_:focus-visible]:outline-current"
      >
        <div className="flex min-h-11 items-center gap-4 sm:gap-6">
          <Ket
            expression={timerKet(rest > 0, restDone)}
            size={36}
            appearance={restDone ? undefined : "dark"}
          />
          <div role="timer" aria-label="Workout elapsed time" className="grid">
            <span className={timerLabel}>Elapsed</span>{" "}
            <strong className={timerValue}>{formatDuration(elapsed)}</strong>
          </div>
          <div role="timer" aria-label="Rest timer" className="grid">
            <span className={timerLabel}>Rest</span>{" "}
            <strong
              className={cn(
                timerValue,
                rest > 0 && "text-volt",
                restDone && "text-done-soft-foreground",
              )}
            >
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
              size="sm"
              className="ml-auto bg-current/15 text-inherit hover:bg-current/25 hover:text-inherit"
              onClick={(_event, details) => setRest(null, details.source)}
            >
              Skip rest
            </Button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <ProgressBar
            value={(completed + skipped) / sets.length}
            className="h-1.5 flex-1 bg-ink-foreground/15 in-data-[state=rest-finished]:bg-meter-track"
          />
          <strong
            data-slot="set-count"
            className="text-meta font-semibold whitespace-nowrap text-ink-muted tabular-nums in-data-[state=rest-finished]:text-done-soft-foreground"
          >
            {completed}/{sets.length} sets done
            {skipped > 0 && (
              <small className="text-[length:inherit] text-inherit">
                {" "}
                · {skipped} skipped
              </small>
            )}
          </strong>
        </div>
        <p
          data-slot="rest-announcement"
          className="m-0 text-sm font-semibold empty:hidden"
          role="status"
        >
          {restDone
            ? `Rest done.${nextSet ? ` Next: ${nextSet.name}, set ${nextSet.index + 1}.` : " Every set is handled."}`
            : ""}
        </p>
        {inputs.message?.place === "timer" && (
          <p className="m-0 font-semibold" role="alert">
            {inputs.message.text}
          </p>
        )}
      </div>
      <Disclosure
        className="rounded-md border border-border bg-card px-4 [&>button]:text-[0.9375rem]"
        summary="Rest controls"
      >
        <div className="grid gap-3 pb-4">
          <div className="flex flex-wrap items-end gap-2">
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
              value={
                restOverride === null ? "prescribed" : String(restOverride)
              }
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
              className="bg-accent text-accent-foreground"
              onClick={(_event, details) =>
                setRest(Date.now() + restDuration * 1000, details.source)
              }
            >
              Start new {formatDuration(restDuration)} rest
            </Button>
          </div>
          <p className="m-0 text-sm text-muted-foreground">
            Applies to sets marked Done in this workout on this device. Rest
            starts when you mark a set Done.
          </p>
        </div>
      </Disclosure>
      <p className="m-0 max-w-prose text-[0.9375rem] text-secondary-foreground">
        Warm up for 5 minutes, then do light practice sets. Keep 2–3 reps in
        reserve.{" "}
        {loadNote(
          workout.exercises.map((exercise) => exercise.prescription),
          settings.units,
        )}{" "}
        Each side has its own reps.
      </p>
      <InputNotices inputs={inputs} />
      <div className="grid gap-3">
        <ExerciseList
          workout={workout}
          settings={settings}
          inputs={inputs}
          history={history}
          startRest
          restOverride={restOverride}
        />
      </div>
      <NotesField inputs={inputs} />
      <Card data-slot="finish-bar" className="gap-3">
        {inputs.message?.place === "finish" && (
          <p
            className="m-0 text-meta font-semibold text-missed-soft-foreground"
            role="alert"
          >
            {inputs.message.text}
          </p>
        )}
        <Button
          appearance="primary"
          className="w-full sm:w-fit"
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
        <p className="m-0 text-meta text-muted-foreground">
          Mark each set Done or Skipped to finish. Skipped sets do not count
          towards a weight increase. Results sync when the save status says
          Saved.
        </p>
      </Card>
      <Disclosure
        className="rounded-md border border-dashed border-border-strong px-4 text-secondary-foreground"
        summary="Discard this workout"
      >
        <div className="grid justify-items-start gap-3 pb-4">
          <p className="m-0 text-sm text-muted-foreground">
            This removes the draft. Completed history stays available.
          </p>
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
        </div>
      </Disclosure>
    </Page>
  );
}

const timerLabel =
  "text-eyebrow text-ink-muted uppercase in-data-[state=rest-finished]:text-done-soft-foreground";
const timerValue = "text-2xl leading-tight font-extrabold tabular-nums";

/** A notice about typed values, on a tinted volt surface. */
const noticeClass =
  "m-0 rounded-md border border-accent-border bg-accent px-3.5 py-3 text-sm text-accent-foreground";

export function InputNotices({ inputs }: { inputs: WorkoutInputs }) {
  return (
    <>
      {/* Always shown, so saving a field never moves the controls below. */}
      <p className="m-0 text-meta text-muted-foreground">
        Typed values stay on this device until you leave the set, press Done or
        Skip, or leave this page. Then they save to your account.
      </p>
      {inputs.held.some((key) => !inputs.unconfirmed.includes(key)) && (
        <p className={noticeClass} role="alert">
          A highlighted value changed on another device. Your typed value is
          still here. Leave the field to save it, or retype the saved value.
        </p>
      )}
      {inputs.unconfirmed.length > 0 && (
        <p className={noticeClass} role="alert">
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
      className={cn(noticeClass, !message && "invisible")}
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
      className="min-h-12 w-full min-w-0 rounded-md border border-input bg-muted px-2.5 py-1.5 text-lg font-semibold text-foreground tabular-nums transition-colors group-data-[state=done]/set:bg-card/75 group-data-[state=skipped]/set:text-muted-foreground focus:border-ring focus:bg-card aria-invalid:border-2 aria-invalid:border-missed aria-invalid:bg-missed-soft"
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
        <span
          className="text-meta font-semibold text-missed-soft-foreground"
          role="alert"
        >
          {inputs.message.text}
        </span>
      )}
    </Field>
  );
}

const setLabel = "grid min-w-0 gap-1";
const setLabelText =
  "text-[0.6875rem] leading-tight font-semibold text-muted-foreground";
const setError =
  "col-span-full m-0 text-meta font-semibold text-missed-soft-foreground";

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
    function act(si: number, change: Partial<SetEntry>, source?: string) {
      const agent = source === "agent";
      const saved = inputs.commit({
        keys: agent ? [] : setKeys(ei, si),
        dropInvalid: !agent && change.skipped === true,
        place: `${ei}:${si}`,
        change: (current) =>
          applySetChange(current, ei, si, change, {
            startRest: Boolean(startRest),
            now: Date.now(),
            restSeconds: restOverride,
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
    const loadLabel = loadWording(p, settings.units);
    // Load, reps or seconds, the right side's and reps left, as recorded.
    const fields =
      Number(loadLabel.weighed) +
      1 +
      Number(Boolean(p.side)) +
      Number(p.mode === "reps");
    // The next set to do in the current exercise carries the volt button.
    const nextIndex =
      ei === current
        ? exercise.sets.findIndex((set) => !set.done && !set.skipped)
        : -1;
    return (
      <Card
        as="article"
        data-slot="exercise"
        data-current={ei === current || undefined}
        className="relative gap-3 data-current:overflow-hidden data-current:border-emphasis data-current:before:absolute data-current:before:inset-x-0 data-current:before:top-0 data-current:before:h-1.5 data-current:before:bg-volt"
        key={ei}
      >
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3">
          <span className="inline-grid h-7 min-w-7 flex-none place-items-center rounded-full bg-muted px-1.5 text-meta font-bold text-secondary-foreground tabular-nums in-data-current:bg-emphasis in-data-current:text-emphasis-foreground">
            {String(ei + 1).padStart(2, "0")}
          </span>
          <div className="grid gap-0.5">
            <h3 className="m-0 flex flex-wrap items-center gap-1.5 text-card-title">
              {p.name}
              {ei === current && <Badge variant="volt">Current</Badge>}
            </h3>
            <p className="m-0 text-meta text-muted-foreground tabular-nums">
              {prescriptionText(p)}
            </p>
          </div>
          <ExerciseHelp id={p.id} prescription={p} />
        </div>
        {(history || advice) && (
          <div className="grid gap-1 text-sm">
            {history && (
              <p className="m-0 text-secondary-foreground">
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
            {advice && (
              <p className="m-0 font-semibold text-done-soft-foreground">
                {advice.text}
              </p>
            )}
          </div>
        )}
        <div data-slot="sets" className="grid gap-2">
          {exercise.sets.map((set, si) => {
            const name = `${exerciseNames[ei]} set ${si + 1}`;
            const problems = setKeys(ei, si).flatMap((key) =>
              inputs.errors[key] ? [{ key, text: inputs.errors[key] }] : [],
            );
            return (
              <div
                data-slot="set"
                data-state={
                  set.done ? "done" : set.skipped ? "skipped" : undefined
                }
                className={cn(
                  "group/set grid items-end gap-2 rounded-md border border-border bg-card p-2.5 transition-colors data-[state=done]:border-done-border data-[state=done]:bg-done-soft data-[state=skipped]:border-dashed data-[state=skipped]:bg-muted",
                  // From 1200px the set is one row; below it the number and
                  // Controlled share a top line above the fields and actions.
                  "min-[1200px]:grid-cols-[1.75rem_repeat(4,minmax(0,6.5rem))_minmax(0,1fr)_auto]",
                  fields === 4
                    ? "grid-cols-[repeat(4,minmax(0,1fr))]"
                    : "grid-cols-[repeat(3,minmax(0,1fr))]",
                )}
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
                <div className="col-span-full flex items-center gap-2 min-[1200px]:contents">
                  <span className="grid size-7 flex-none place-items-center rounded-full bg-muted text-meta font-bold tabular-nums group-data-[state=done]/set:bg-done group-data-[state=done]/set:text-done-foreground min-[1200px]:col-1 min-[1200px]:row-1 min-[1200px]:mb-2.5 min-[1200px]:self-end">
                    {si + 1}
                  </span>
                  <Checkbox
                    className="ml-auto items-stretch gap-1.5 text-meta font-semibold text-secondary-foreground min-[1200px]:col-6 min-[1200px]:row-1 min-[1200px]:self-center min-[1200px]:justify-self-end [&_[role=checkbox]]:relative [&_[role=checkbox]]:self-center [&_[role=checkbox]]:before:absolute [&_[role=checkbox]]:before:-inset-x-1.5 [&_[role=checkbox]]:before:-inset-y-3 [&_[role=checkbox]]:before:content-[''] group-data-[state=done]/set:[&_[role=checkbox]]:data-checked:border-done group-data-[state=done]/set:[&_[role=checkbox]]:data-checked:bg-done group-data-[state=done]/set:[&_[role=checkbox]]:data-checked:text-done-foreground [&>label]:flex [&>label]:cursor-pointer [&>label]:items-center"
                    label={
                      <>
                        Controlled<Hidden>{name}</Hidden>
                      </>
                    }
                    checked={set.controlled}
                    onCheckedChange={(controlled, details) =>
                      act(si, { controlled }, details.source)
                    }
                  />
                </div>
                {loadLabel.weighed && (
                  <label className={setLabel}>
                    <span className={setLabelText}>{loadLabel.heading}</span>
                    {numberInput(
                      si,
                      "loadKg",
                      `${name} weight, ${loadLabel.unit}`,
                      {
                        inputMode: "decimal",
                        max: Math.floor(displayLoad(1000, settings.units)),
                        step: "any",
                      },
                    )}
                  </label>
                )}
                <label className={setLabel}>
                  <span className={setLabelText}>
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
                  <label className={setLabel}>
                    <span className={setLabelText}>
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
                  <label className={setLabel}>
                    <span className={setLabelText}>Reps left</span>
                    {/* Read as "Reps left, …" like its label, and apart from the
                        set's reps field, whose name this would otherwise hold. */}
                    {numberInput(si, "rir", `Reps left, ${name}`, {
                      inputMode: "numeric",
                      max: 10,
                      step: "1",
                    })}
                  </label>
                )}
                <div className="col-span-full flex items-center gap-1.5 min-[1200px]:col-7 min-[1200px]:row-1 min-[1200px]:justify-end">
                  <Toggle
                    appearance={
                      set.done || si === nextIndex ? "primary" : "outline"
                    }
                    className={cn(
                      "flex-auto min-[1200px]:flex-none",
                      set.done &&
                        "border-done bg-done text-done-foreground shadow-none hover:border-done-hover hover:bg-done-hover dark:shadow-none",
                    )}
                    aria-label={`${name} ${set.done ? "completed" : "complete"}`}
                    pressed={set.done}
                    onPressedChange={(done, details) =>
                      act(si, { done, skipped: false }, details.source)
                    }
                  >
                    {set.done ? "✓ Done" : "Done"}
                  </Toggle>
                  <Toggle
                    appearance="ghost"
                    className="px-3"
                    aria-label={`${name} ${set.skipped ? "skipped" : "skip"}`}
                    pressed={set.skipped}
                    onPressedChange={(skipped, details) =>
                      act(si, { skipped, done: false }, details.source)
                    }
                  >
                    {set.skipped ? "Skipped" : "Skip"}
                  </Toggle>
                </div>
                {problems.map((problem) => (
                  <p
                    className={setError}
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
                  <p className={setError}>
                    Check this weight is in {settings.units}, then leave the set
                    to save it.
                  </p>
                ) : (
                  inputs.held.some((key) => setKeys(ei, si).includes(key)) && (
                    <p className={setError}>
                      Saved on another device since you typed here.
                    </p>
                  )
                )}
                {inputs.message?.place === `${ei}:${si}` && (
                  <p className={setError} role="alert">
                    {inputs.message.text}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </Card>
    );
  });
}
