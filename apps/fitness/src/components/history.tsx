import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useLocation } from "@tanstack/react-router";
import { Button, buttonVariants } from "@bent/ui/sdk/button";
import { TextField } from "./fields";
import {
  correctionReplacement,
  formatDate,
  setResult,
  trainingRecords,
} from "@bent/fitness-contracts/domain";
import type { RecordEntry, Workout } from "@bent/fitness-contracts/domain";
import { useAccount } from "./account-context";
import { useAgentCheck } from "./agent-hooks";
import { ConfirmButton, confirmLeave } from "./confirm";
import { ExerciseList, InputNotices, NotesField } from "./workout";
import { useWorkoutInputs } from "./workout-inputs";
import { ProgressTabs } from "./progress-screen";
import {
  correctionStatus,
  EditConflict,
  editStatus,
  removeSeen,
  seenTarget,
} from "./record-edit";
import type { OpenedCorrection } from "./record-edit";
import { Disclosure } from "@bent/ui/sdk/disclosure";

import { workoutCompletedTitle } from "@bent/fitness-contracts/ket";
import { Ket } from "./ket";

declare module "@tanstack/react-router" {
  interface HistoryState {
    fitnessCompletedWorkout?: string;
  }
}

type WorkoutEntry = RecordEntry & { data: Workout };
const correctionSaveLabel = "Save correction";

function correctionConflictMessage(status: "changed" | "removed") {
  return status === "changed"
    ? "This correction changed. Review the saved version before continuing."
    : "This correction was removed. Save your changes as a new correction to keep them.";
}

type CorrectionEntry = RecordEntry & {
  data: Extract<RecordEntry["data"], { kind: "workoutCorrection" }>;
};

function correctionsByWorkout(records: RecordEntry[]) {
  const corrections = new Map<string, CorrectionEntry>();
  for (const record of records)
    if (record.data.kind === "workoutCorrection")
      corrections.set(record.data.workoutId, { ...record, data: record.data });
  return corrections;
}

export function History() {
  const { sync, settings, date } = useAccount();
  const completedWorkout = useLocation({
    select: (location) => location.state.fitnessCompletedWorkout,
  });
  const target = useLocation({ select: (location) => location.hash });
  const [correcting, setCorrecting] = useState<string>();
  const [notice, setNotice] = useState("");
  const corrections = correctionsByWorkout(sync.records);
  const originals = new Map<string, WorkoutEntry>();
  for (const record of sync.records)
    if (record.data.kind === "workout" && record.data.finishedAt)
      originals.set(record.id, { ...record, data: record.data });
  const sessions = trainingRecords(sync.records)
    .flatMap((record) =>
      (record.data.kind === "workout" && record.data.finishedAt) ||
      record.data.kind === "run"
        ? [{ ...record, data: record.data }]
        : [],
    )
    .sort(
      (a, b) =>
        b.data.date.localeCompare(a.data.date) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const focusedResult = sessions.find(
    ({ id }) => `result-${id}` === target,
  )?.id;
  useEffect(() => {
    if (!focusedResult || correcting) return;
    const element = document.getElementById(`result-${focusedResult}`);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "center" });
  }, [focusedResult, correcting]);
  const removed = [...corrections.values()].flatMap((correction) => {
    const original = originals.get(correction.data.workoutId);
    return correction.data.replacement === null && original
      ? [{ correction, original }]
      : [];
  });
  const removedLabels = withPlaces(
    removed.map(
      ({ original }) =>
        `${original.data.name} on ${formatDate(original.data.date)}`,
    ),
  );
  const removedApprovals = approvalNames(
    removed.map(({ original }) => ({
      date: original.data.date,
      name: original.data.name,
    })),
  );
  const original = correcting ? originals.get(correcting) : undefined;
  if (original)
    return (
      <CorrectionEditor
        original={original}
        correction={corrections.get(original.id)}
        onClose={(message) => {
          setCorrecting(undefined);
          setNotice(message);
        }}
      />
    );
  /** A failed save fails an agent's press with the reason; a person sees it above. */
  function failed(source: string | undefined) {
    if (source === "agent")
      throw new Error(
        "The change didn't save. The save status at the top of the page shows why.",
      );
  }
  const removeQuestion = (label: string) => ({
    title: "Remove workout?",
    description: `Remove ${label} from History and weight suggestions? You can restore it from Removed workouts.`,
    confirm: "Remove",
  });
  // Sessions that read the same show their place among them, on the card
  // and in every question, so each one names a single session.
  const sessionLabels = withPlaces(
    sessions.map(
      (record) =>
        `${record.data.kind === "run" ? "Easy run" : record.data.name} on ${formatDate(record.data.date)}`,
    ),
  );
  const sessionApprovals = approvalNames(
    sessions.map((record) => ({
      date: record.data.date,
      name: record.data.kind === "run" ? "Easy run" : record.data.name,
    })),
  );
  const restoreQuestion = (name: string) => ({
    title: "Restore original results?",
    description: `Restore the original recorded results for ${name}? Your correction will be removed.`,
    confirm: "Restore",
  });
  function remove(workout: WorkoutEntry, source: string | undefined) {
    const correction = corrections.get(workout.id);
    // The correction the person saw must still be the current one.
    if (
      correction &&
      editStatus(correction, sync.latest(correction.id)) !== "current"
    ) {
      failed(source);
      return;
    }
    if (
      sync.put(
        {
          kind: "workoutCorrection",
          workoutId: workout.id,
          replacement: null,
          reason: "Removed from history",
        },
        correction?.id,
        correction?.revision ?? 0,
      )
    )
      setNotice(
        `Removed ${workout.data.name} on ${formatDate(workout.data.date)}.`,
      );
    else failed(source);
  }
  function restore(
    correction: CorrectionEntry,
    name: string,
    source: string | undefined,
  ) {
    if (removeSeen(sync, correction))
      setNotice(`Restored the original results for ${name}.`);
    else failed(source);
  }
  return (
    <section data-feedback-private data-feedback-redact>
      <header className="page-head">
        <h1>History</h1>
      </header>
      <ProgressTabs />
      {!notice &&
        completedWorkout !== undefined &&
        sessions.some(
          (session) =>
            session.data.kind === "workout" && session.id === completedWorkout,
        ) && (
          <p
            key={completedWorkout}
            className="ket-completion ket-row"
            role="status"
          >
            <Ket expression="celebrate" motion size={68} />
            {workoutCompletedTitle}
          </p>
        )}
      <p role="status">{notice}</p>
      {!sessions.length && (
        <p className="empty">
          Your completed workouts and runs will appear here.
        </p>
      )}
      {sessions.map((record, index) => {
        const label = sessionLabels[index] ?? "";
        const approval = sessionApprovals[index] ?? label;
        if (record.data.kind === "run")
          return (
            <article
              className="card history-entry"
              key={record.id}
              id={`result-${record.id}`}
              tabIndex={-1}
            >
              <h2>{formatDate(record.data.date)} · Easy run</h2>
              <p>
                {record.data.minutes} min · {record.data.distanceKm} km
              </p>
              {record.data.notes && <p>{record.data.notes}</p>}
              <div className="row history-actions">
                <Button
                  className={buttonVariants({ appearance: "outline" })}
                  render={
                    <Link
                      to="/run"
                      search={{ runId: record.id }}
                      aria-label={`Edit ${label}`}
                    />
                  }
                >
                  Edit run
                </Button>
                <ConfirmButton
                  appearance="ghost"
                  aria-label={`Remove ${label}`}
                  question={{
                    title: "Remove run?",
                    description: `Remove the ${label}?`,
                    confirm: "Remove",
                  }}
                  // Its time and distance tell runs on the same day apart.
                  agentConfirm={`Removes the ${runWords(sessions, index)}`}
                  target={seenTarget(record)}
                  onConfirm={(source) => {
                    if (removeSeen(sync, record))
                      setNotice(`Removed the ${label}.`);
                    else failed(source);
                  }}
                >
                  Remove run
                </ConfirmButton>
              </div>
            </article>
          );
        const workout = record.data;
        const correction = corrections.get(record.id);
        const originalEntry = originals.get(record.id);
        return (
          <Disclosure
            className="card history-entry"
            id={`result-${record.id}`}
            tabIndex={-1}
            // The day the page shows opens, as it does when the date changes.
            key={`${record.id}:${workout.date === date || focusedResult === record.id}`}
            defaultOpen={workout.date === date || focusedResult === record.id}
            summary={
              <>
                {formatDate(workout.date)} · {workout.name}
                {label.match(/ \(\d+ of \d+\)$/)?.[0]}
                {correction && <span className="tag">Corrected</span>}
              </>
            }
          >
            {workout.exercises.map((exercise, i) => (
              <div className="history-exercise" key={i}>
                <strong>{exercise.prescription.name}</strong>
                <p>
                  {exercise.sets
                    .map((set) =>
                      setResult(set, exercise.prescription, settings.units),
                    )
                    .join(" · ")}
                </p>
              </div>
            ))}
            {workout.notes && <p>{workout.notes}</p>}
            {correction && (
              <p className="muted">Correction note: {correction.data.reason}</p>
            )}
            {originalEntry && (
              <div className="row history-actions">
                <Button
                  appearance="outline"
                  aria-label={`Correct ${label}`}
                  onClick={() => {
                    setNotice("");
                    setCorrecting(record.id);
                  }}
                >
                  Correct results
                </Button>
                {correction && (
                  <ConfirmButton
                    appearance="ghost"
                    aria-label={`Restore original results for ${label}`}
                    question={restoreQuestion(label)}
                    agentConfirm={`Restores the original results for ${approval} and removes your correction`}
                    target={seenTarget(correction)}
                    onConfirm={(source) => restore(correction, label, source)}
                  >
                    Restore original
                  </ConfirmButton>
                )}
                <ConfirmButton
                  appearance="ghost"
                  aria-label={`Remove ${label}`}
                  question={removeQuestion(label)}
                  agentConfirm={`Removes ${approval} from History and weight suggestions`}
                  target={`${originalEntry.id}:${correction ? seenTarget(correction) : ""}`}
                  onConfirm={(source) => remove(originalEntry, source)}
                >
                  Remove workout
                </ConfirmButton>
              </div>
            )}
          </Disclosure>
        );
      })}
      {removed.length > 0 && (
        <>
          <h2 className="section-label">Removed workouts</h2>
          <p className="muted">
            These workouts are hidden from History, your schedule and weight
            suggestions. Your account export keeps the original results.
          </p>
          {removed.map(({ correction }, index) => {
            const label = removedLabels[index] ?? "";
            const approval = removedApprovals[index] ?? label;
            return (
              <div className="list-row" key={correction.id}>
                <span>{label}</span>
                <ConfirmButton
                  appearance="ghost"
                  aria-label={`Restore ${label}`}
                  question={restoreQuestion(label)}
                  agentConfirm={`Restores the original results for ${approval}`}
                  target={seenTarget(correction)}
                  onConfirm={(source) => restore(correction, label, source)}
                >
                  Restore
                </ConfirmButton>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

/** The correction values an editor opens with. */
function openCorrection(
  original: WorkoutEntry,
  correction?: { id: string; revision: number; data: CorrectionEntry["data"] },
) {
  const workout: Workout = {
    ...(correction?.data.replacement ?? original.data),
    finishedAt: null,
    restUntil: null,
  };
  return {
    version: {
      id: correction?.id ?? crypto.randomUUID(),
      revision: correction?.revision ?? 0,
      data: correction?.data ?? null,
    } satisfies OpenedCorrection,
    workout,
    reason: correction?.data.reason ?? "",
  };
}

function CorrectionEditor({
  original,
  correction,
  onClose,
}: {
  original: WorkoutEntry;
  correction: CorrectionEntry | undefined;
  onClose: (message: string) => void;
}) {
  const { sync, settings, today } = useAccount();
  // Saving checks the correction still matches the version this editor opened.
  const [opened, setOpened] = useState(() =>
    openCorrection(original, correction),
  );
  const [draft, setDraft] = useState<Workout>(opened.workout);
  const latest = useRef(draft);
  const [reason, setReason] = useState(opened.reason);
  const reasonLabel = "Reason for correction";
  const reasonRequired = "Enter a short reason for the correction.";
  useAgentCheck(reasonLabel, (action, args) => {
    if (
      action === "clear" ||
      (action === "setValue" &&
        (typeof args[0] !== "string" || !args[0].trim()))
    )
      return reasonRequired;
  });
  const [date, setDate] = useState(opened.workout.date);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<"changed" | "removed">();
  const [closing, setClosing] = useState(false);
  const inputs = useWorkoutInputs({
    workout: draft,
    units: settings.units,
    storageKey: null,
    save: (next) => {
      latest.current = next;
      setDraft(next);
      return true;
    },
  });
  /** A saved correction for this workout under another ID. */
  function otherCorrection(id: string) {
    const other = sync.records.find(
      (record) =>
        record.data.kind === "workoutCorrection" &&
        record.data.workoutId === original.id &&
        record.id !== id,
    );
    return other?.data.kind === "workoutCorrection"
      ? { ...other, data: other.data }
      : undefined;
  }
  const live = sync.records.find((record) => record.id === opened.version.id);
  const liveOther = otherCorrection(opened.version.id);
  const derived = correctionStatus(
    opened.version,
    { revision: live?.revision ?? 0, data: live?.data ?? null },
    liveOther,
  );
  const status = derived === "current" ? checked : derived;
  useAgentCheck(correctionSaveLabel, (action) =>
    action === "press" && status
      ? correctionConflictMessage(status)
      : undefined,
  );
  const saved =
    liveOther?.data ??
    (live?.data.kind === "workoutCorrection" ? live.data : undefined);
  const dirty =
    !closing &&
    (inputs.pending ||
      reason !== opened.reason ||
      date !== opened.workout.date ||
      JSON.stringify(draft) !== JSON.stringify(opened.workout));
  useBlocker({
    shouldBlockFn: ({ action }) =>
      dirty && !confirmLeave("Leave without saving this correction?", action),
    enableBeforeUnload: dirty,
  });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const label = `${original.data.name} on ${formatDate(original.data.date)}`;
  /** The newest saved correction for this workout, including other tabs. */
  function savedVersion(): OpenedCorrection | undefined {
    const other = otherCorrection(opened.version.id);
    if (other)
      return { id: other.id, revision: other.revision, data: other.data };
    const current = sync.latest(opened.version.id);
    return current.data?.kind === "workoutCorrection"
      ? {
          id: opened.version.id,
          revision: current.revision,
          data: current.data,
        }
      : undefined;
  }
  /** Shows and returns why this correction could not be queued. */
  function save(target: OpenedCorrection) {
    function fail(message: string) {
      setError(message);
      return message;
    }
    if (!reason.trim()) return fail(reasonRequired);
    if (!date || date > today) return fail("Choose today or an earlier date.");
    if (!inputs.commit({ change: (workout) => ({ ...workout, date }) }))
      return inputs.failure();
    const result = correctionReplacement(original.data, latest.current, date);
    if ("problem" in result) return fail(result.problem);
    const state = correctionStatus(
      target,
      sync.latest(target.id),
      otherCorrection(target.id),
    );
    if (state !== "current") {
      setChecked(state);
      setError("");
      return correctionConflictMessage(state);
    }
    if (
      sync.put(
        {
          kind: "workoutCorrection",
          workoutId: original.id,
          replacement: result.replacement,
          reason: reason.trim(),
        },
        target.id,
        target.revision,
      )
    ) {
      setClosing(true);
      onClose(`Saved corrected results for ${label}.`);
    } else
      return fail(
        "This correction could not be saved. Check the message above, then cancel and reopen the workout.",
      );
  }
  /** Replaces the typed values with the saved correction. */
  function loadSaved() {
    const next = savedVersion();
    if (!next?.data) return;
    if (!next.data.replacement) {
      setClosing(true);
      inputs.clear();
      onClose(
        `${label} was removed from History on another device. Restore it from Removed workouts to correct it.`,
      );
      return;
    }
    const version = openCorrection(original, { ...next, data: next.data });
    setOpened(version);
    inputs.clear();
    latest.current = version.workout;
    setDraft(version.workout);
    setReason(version.reason);
    setDate(version.workout.date);
    setChecked(undefined);
    setError("");
  }
  return (
    <section data-feedback-private data-feedback-redact>
      <p className="eyebrow">
        Correct results · {formatDate(original.data.date)}
      </p>
      <h1 ref={heading} tabIndex={-1}>
        Correct {original.data.name}
      </h1>
      <p className="lede">
        Your corrected results replace the originals in History, your schedule
        and future weight suggestions. Your account export keeps the original
        results, and you can restore them at any time.
      </p>
      <div className="card form-grid">
        <TextField
          label="Workout date"
          type="date"
          value={date}
          max={today}
          required
          onValueChange={setDate}
        />
        <TextField
          label={reasonLabel}
          value={reason}
          maxLength={160}
          required
          placeholder="e.g. Entered the wrong weight"
          onValueChange={setReason}
        />
      </div>
      <InputNotices inputs={inputs} />
      <ExerciseList workout={draft} settings={settings} inputs={inputs} />
      <NotesField inputs={inputs} />
      {inputs.message?.place === "finish" && (
        <p role="alert">{inputs.message.text}</p>
      )}
      {status && (
        <EditConflict
          status={status}
          noun="correction"
          current={
            saved
              ? saved.replacement
                ? `${formatDate(saved.replacement.date)} · ${saved.reason}`
                : "removed from History"
              : undefined
          }
          onKeepMine={() => {
            const next = savedVersion();
            if (!next) return;
            setOpened((value) => ({ ...value, version: next }));
            setChecked(undefined);
            save(next);
          }}
          onUseCurrent={loadSaved}
          onSaveAsNew={() =>
            save({ id: crypto.randomUUID(), revision: 0, data: null })
          }
        />
      )}
      {error && <p role="alert">{error}</p>}
      <div className="row history-actions">
        <Button
          appearance="primary"
          disabled={Boolean(status)}
          onClick={(_, details) => {
            const problem = save(opened.version);
            if (details.source === "agent" && problem) throw new Error(problem);
          }}
        >
          {correctionSaveLabel}
        </Button>
        <ConfirmButton
          appearance="ghost"
          when={dirty}
          question={{
            title: "Discard the changes to this correction?",
            confirm: "Discard",
            cancel: "Keep editing",
          }}
          agentConfirm="Discards the changes to this correction"
          onConfirm={() => {
            setClosing(true);
            inputs.clear();
            onClose("");
          }}
        >
          Cancel
        </ConfirmButton>
      </div>
    </section>
  );
}

/**
 * How an approval names a run: its date, time and distance, and its place
 * among the runs that read the same, so the person can tell which one the
 * assistant means.
 */
function runWords(records: RecordEntry[], index: number) {
  const words = ({ data }: RecordEntry) =>
    data.kind === "run"
      ? `easy run on ${formatDate(data.date)}, ${data.minutes} min, ${data.distanceKm} km`
      : "";
  const own = records[index];
  if (!own) return "run";
  const same = records.filter((record) => words(record) === words(own));
  return same.length > 1
    ? `${words(own)} (${same.indexOf(own) + 1} of ${same.length} that read the same)`
    : words(own);
}

/** Adds " (N of M)" to labels that more than one item shares, in order. */
export function withPlaces(labels: string[]) {
  return labels.map((label, index) => {
    const same = labels.flatMap((other, at) => (other === label ? [at] : []));
    return same.length > 1
      ? `${label} (${same.indexOf(index) + 1} of ${same.length})`
      : label;
  });
}

/**
 * How approvals name sessions, within the 200 characters UI SDK shows: the
 * date and, for sessions that read the same, their place come first, then
 * the name, shortened, so a long name can't hide which session it is.
 */
export function approvalNames(sessions: { date: string; name: string }[]) {
  // Sessions are told apart by the words the person reads.
  const shown = sessions.map(({ date, name }) => ({
    day: formatDate(date),
    short: name.length > 60 ? `${name.slice(0, 59)}…` : name,
  }));
  const keys = shown.map(({ day, short }) => `${day}:${short}`);
  return shown.map(({ day, short }, index) => {
    const same = keys.flatMap((key, at) => (key === keys[index] ? [at] : []));
    const place =
      same.length > 1
        ? `, session ${same.indexOf(index) + 1} of ${same.length}`
        : "";
    return `${day}${place}: ${short}`;
  });
}
