import {
  legacyWorkoutInputKey,
  workoutInputKey,
  workoutRestKey,
} from "../storage-keys";
import { workoutCompletedTitle } from "@bent/fitness-contracts/ket";
import { Ket } from "./ket";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import { z } from "zod";
import {
  dateSearch,
  displayLoad,
  effectivePrescription,
  formatDate,
  lastExercise,
  loadNote,
  loadWording,
  progression,
  plannedSession,
  runSchema,
  scheduled,
  scheduledSessions,
  regularSessionId,
  unplannedWorkoutSessionId,
  completedActivity,
  sessionResults,
  multipleSessionsContract,
  sessionMinutes,
  setResult,
} from "@bent/fitness-contracts/domain";
import { useAccount } from "./account-context";
import { ExerciseHelp, ExerciseThumb, prescriptionText } from "./exercises";
import { Icon } from "./icons";
import { useStartWorkout } from "./start-workout";
import { TextField } from "./fields";
import { WorkoutEditor } from "./workout";
import type { Entity } from "@bent/fitness-contracts/domain";
import { runningContract, runCopy } from "@bent/fitness-contracts/running";
import {
  extraSessionLocked,
  lockedDay,
  sessionCopy,
  workoutPlanResultId,
} from "@bent/fitness-contracts/week";
import { RunPlanEditor, RunSteps } from "./run-plan";
import { EditConflict, editStatus } from "./record-edit";
import type { Opened } from "./record-edit";

export function PlanScreen({
  date: suppliedDate,
  routineId,
  sessionId,
}: {
  date: string;
  routineId: string;
  sessionId?: string;
}) {
  const { sync, settings, date: selectedDate, today } = useAccount();
  const date = suppliedDate || selectedDate;
  const { start, starting, active } = useStartWorkout();
  const valid = z.iso.date().safeParse(date).success;
  const planned = valid
    ? sessionId
      ? plannedSession(settings, date, sessionId)
      : scheduled(settings, date)
    : undefined;
  const routine = sessionId
    ? planned?.type === "strength" &&
      (!routineId || planned.routine?.id === routineId)
      ? planned.routine
      : undefined
    : routineId
      ? planned?.type === "strength" && planned.routine?.id === routineId
        ? planned.routine
        : settings.routines.find((item) => item.id === routineId)
      : planned?.type === "strength"
        ? planned.routine
        : undefined;
  if (!valid || !routine) return <Unavailable title="Plan unavailable" />;
  const intro = planned?.intro ?? false;
  // A future plan is done today, so it uses today's introduction setting.
  const workoutDate = date > today ? today : date;
  const workoutIntro = scheduled(settings, workoutDate).intro;
  const recordedId = workoutPlanResultId(
    settings,
    date,
    routine.id,
    sessionId,
    sync.records,
  );
  const independentWorkoutId =
    sync.storedContract >= multipleSessionsContract
      ? unplannedWorkoutSessionId
      : undefined;
  const startSessionId =
    recordedId || workoutDate !== date
      ? independentWorkoutId
      : (sessionId ??
        (sync.storedContract >= multipleSessionsContract &&
        planned?.type === "strength" &&
        planned.routine?.id === routine.id
          ? regularSessionId
          : undefined));
  const label =
    date > today
      ? "Do this workout today"
      : date < today
        ? `Log workout for ${formatDate(date)}`
        : "Start workout";
  return (
    <section
      className="plan-preview"
      data-feedback-private
      data-feedback-redact
    >
      <Button
        className="back-link"
        render={<Link to="/" search={dateSearch(date, today)} />}
      >
        <Icon name="back" size={16} /> Back to week
      </Button>
      <header className="page-head">
        <p className="eyebrow">
          Workout plan · {formatDate(date)}
          {date === today ? " · Today" : date > today ? " · Planned" : ""}
        </p>
        <h1>{routine.name}</h1>
        <p className="subtitle">
          About {sessionMinutes(routine, intro)} min ·{" "}
          {routine.exercises.length} exercises ·{" "}
          {intro ? "Introduction · up to 2 sets each" : "Full session"}
        </p>
      </header>
      <div className="plan-summary input-notice">
        <p>
          Warm up for 5 minutes, then do light practice sets. Keep 2–3 reps in
          reserve. {loadNote(routine.exercises, settings.units)}
        </p>
        {recordedId && (
          <p>
            You recorded {routine.name} for {formatDate(date)}.{" "}
            <Button
              render={
                <Link
                  to="/history"
                  search={dateSearch(date, today)}
                  hash={`result-${recordedId}`}
                />
              }
            >
              View results
            </Button>
          </p>
        )}
      </div>
      <div className="plan-list">
        {routine.exercises.map((prescription, index) => {
          const exercise = effectivePrescription(prescription, intro);
          const previous = lastExercise(
            sync.records,
            exercise.id,
            settings.exerciseLinks,
            exercise,
          );
          const advice = progression(exercise, previous, settings);
          return (
            <article className="plan-exercise" key={`${exercise.id}:${index}`}>
              <ExerciseThumb id={exercise.id} />
              <div>
                <h2>
                  <span className="number">
                    {String(index + 1).padStart(2, "0")}
                  </span>{" "}
                  {exercise.name}
                </h2>
                <p className="prescription">{prescriptionText(exercise)}</p>
                <ExerciseHelp id={exercise.id} prescription={exercise} />
              </div>
              <div>
                <p className="previous">
                  Last time:{" "}
                  {previous
                    ? previous.sets
                        .map((set) =>
                          setResult(set, previous.prescription, settings.units),
                        )
                        .join(" · ")
                    : "Your first recorded session"}
                </p>
                <p className="suggestion">
                  {advice.text}
                  {loadWording(exercise, settings.units).weighed &&
                  advice.loadKg !== null
                    ? ` Suggested load: ${displayLoad(advice.loadKg, settings.units)} ${loadWording(exercise, settings.units).unit}.`
                    : ""}
                </p>
              </div>
            </article>
          );
        })}
      </div>
      <div className="action-bar">
        {active ? (
          <>
            <p className="action-note">You have a workout in progress.</p>
            <Button
              className="bent-button bent-button--primary"
              render={<Link to="/workout" search={{ workoutId: active.id }} />}
            >
              Resume workout
            </Button>
          </>
        ) : (
          <>
            <Button
              appearance="primary"
              disabled={starting}
              onClick={() => start(routine, workoutDate, startSessionId)}
            >
              {starting ? "Opening workout…" : label}
            </Button>
            {date < today && (
              <Button
                appearance="outline"
                disabled={starting}
                onClick={() => start(routine, today, independentWorkoutId)}
              >
                Do this workout today
              </Button>
            )}
            {date !== today && (
              <p className="action-note">
                {date > today
                  ? `This starts ${routine.name} now and records it for today, ${formatDate(today)}.${workoutIntro === intro ? "" : workoutIntro ? " Today is in your introduction weeks, so each exercise has up to 2 sets." : " Today uses full sets."}`
                  : `Log workout opens a workout dated ${formatDate(date)} for results you have already done. Do this workout today records it for ${formatDate(today)}.`}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function WorkoutScreen({ workoutId }: { workoutId: string }) {
  const { sync, settings, today, owner } = useAccount();
  const navigate = useNavigate();
  const entry = sync.records.find((record) => record.id === workoutId);
  const finished = entry?.data.kind === "workout" && entry.data.finishedAt;
  const gone = sync.ready && !entry;
  useEffect(() => {
    // Values typed on this device are no longer needed once a workout is finished or discarded.
    if (!finished && !gone) return;
    try {
      if (finished) {
        localStorage.removeItem(workoutInputKey(owner, workoutId));
        localStorage.removeItem(legacyWorkoutInputKey(owner, workoutId));
      }
      localStorage.removeItem(workoutRestKey(owner, workoutId));
    } catch {
      // Ignore unavailable device storage.
    }
  }, [finished, gone, owner, workoutId]);
  if (!entry || entry.data.kind !== "workout")
    return <Unavailable title="Workout unavailable" />;
  const workoutDate = entry.data.date;
  if (entry.data.finishedAt)
    return (
      <section className="page-head">
        <Ket expression="celebrate" motion size={104} />
        <h1>{workoutCompletedTitle}</h1>
        <p>
          View your results in History. Check the save status before closing the
          app.
        </p>
        <Button
          render={
            <Link to="/history" search={dateSearch(workoutDate, today)} />
          }
        >
          Open history
        </Button>
      </section>
    );
  return (
    <>
      <Button
        className="back-link"
        render={<Link to="/" search={dateSearch(workoutDate, today)} />}
      >
        <Icon name="back" size={16} /> Back to week
      </Button>
      <WorkoutEditor
        entry={{ ...entry, data: entry.data }}
        settings={settings}
        sync={sync}
        onFinish={() =>
          void navigate({
            to: "/history",
            search: dateSearch(workoutDate, today),
            state: { fitnessCompletedWorkout: workoutId },
            replace: true,
          })
        }
        onDiscard={() => void navigate({ to: "/", search: {}, replace: true })}
      />
    </>
  );
}

type Run = Extract<Entity, { kind: "run" }>;
export function RunScreen({
  date,
  runId,
  editPlan,
  sessionId,
  addSession,
}: {
  date: string;
  runId?: string;
  editPlan?: boolean;
  sessionId?: string;
  addSession?: boolean;
}) {
  const { sync, settings, date: selectedDate, today } = useAccount();
  const live = sync.records.find((record) => record.id === runId);
  // The run version the form opened with. Saving checks it is still current.
  const [editing, setEditing] = useState<Opened<Run> | undefined>(() =>
    live?.data.kind === "run"
      ? { id: live.id, revision: live.revision, data: live.data }
      : undefined,
  );
  const [formVersion, setFormVersion] = useState(0);
  const [editingPlan, setEditingPlan] = useState(
    !runId &&
      Boolean(
        (addSession && sync.storedContract >= multipleSessionsContract) ||
        (editPlan && sync.storedContract >= runningContract),
      ),
  );
  const editButton = useRef<HTMLButtonElement>(null);
  const [checked, setChecked] = useState<"changed" | "removed">();
  const form = useRef<HTMLFormElement>(null);
  const run = editing?.data;
  const saved = live?.data.kind === "run" ? live.data : undefined;
  const derived = editStatus(editing, live);
  const status = derived === "current" ? checked : derived;
  const day = run?.date || date || selectedDate;
  const navigate = useNavigate();
  const [error, setError] = useState("");
  if (!z.iso.date().safeParse(day).success || (runId && !editing))
    return <Unavailable title="Run unavailable" />;
  const selected = sessionId
    ? plannedSession(settings, day, sessionId)
    : undefined;
  if (sessionId && selected?.type !== "run")
    return <Unavailable title={sessionCopy.unavailable} />;
  const plan = selected ?? scheduled(settings, day);
  const regularRunPending =
    plan.type === "run" &&
    !sessionResults(
      scheduledSessions(settings, day),
      completedActivity(sync.records).get(day),
    ).has(undefined);
  const datedSessionId = sessionId === regularSessionId ? undefined : sessionId;
  const selectedRunId =
    datedSessionId ??
    (regularRunPending && sync.storedContract >= multipleSessionsContract
      ? regularSessionId
      : undefined);
  const canEdit =
    !run &&
    (datedSessionId
      ? day >= today &&
        !extraSessionLocked(settings, day, sync.records, datedSessionId)
      : !lockedDay(day, today, sync.records) &&
        plan.type !== "strength" &&
        sync.storedContract >= runningContract);
  function closePlan() {
    if (editPlan || addSession) {
      void navigate({ to: "/", search: dateSearch(day, today), replace: true });
    } else {
      setEditingPlan(false);
      requestAnimationFrame(() => editButton.current?.focus());
    }
  }
  function savedVersion() {
    const current = editing ? sync.latest(editing.id) : undefined;
    return editing && current?.data?.kind === "run"
      ? { id: editing.id, revision: current.revision, data: current.data }
      : undefined;
  }
  function save(element: HTMLFormElement, target: Opened<Run> | undefined) {
    const values = new FormData(element);
    const result = runSchema.safeParse({
      kind: "run",
      date: values.get("date"),
      minutes: Number(values.get("minutes")),
      distanceKm: Number(values.get("distance")),
      notes: values.get("notes"),
      unplanned: target?.data.unplanned,
      planSessionId:
        values.get("date") === day
          ? target
            ? target.data.planSessionId
            : selectedRunId
          : undefined,
    });
    if (!result.success) {
      setError("Enter a valid date, duration and distance.");
      return;
    }
    if (result.data.date > today) {
      setError(`Record a run on ${formatDate(today)} or an earlier date.`);
      return;
    }
    if (target) {
      const state = editStatus(target, sync.latest(target.id));
      if (state !== "current") {
        setChecked(state);
        setError("");
        return;
      }
    }
    if (sync.put(result.data, target?.id, target?.revision ?? 0))
      void navigate({
        to: "/history",
        search: dateSearch(result.data.date, today),
        replace: true,
      });
  }
  return (
    <section data-feedback-private data-feedback-redact>
      <Button
        className="back-link"
        render={<Link to="/" search={dateSearch(day, today)} />}
      >
        <Icon name="back" size={16} /> Back to week
      </Button>
      <header className="page-head">
        <p className="eyebrow">
          {run ? "Recorded run" : "Run plan"} · {formatDate(day)}
        </p>
        <h1>
          {run
            ? "Run"
            : ((addSession ? undefined : plan.run?.name) ??
              (editPlan || addSession ? "Run" : "Easy run"))}
        </h1>
        {!run && plan.type === "run" && !plan.run && !editingPlan && (
          <p className="subtitle">{runCopy.easy}</p>
        )}
      </header>
      {!run && plan.run && !editingPlan && (
        <section className="card">
          <h2>{runCopy.steps}</h2>
          <RunSteps run={plan.run} />
        </section>
      )}
      {editingPlan ? (
        <RunPlanEditor
          day={day}
          run={addSession ? undefined : plan.run}
          sessionId={datedSessionId}
          addSession={addSession}
          onClose={closePlan}
        />
      ) : canEdit ? (
        <div className="run-plan-actions">
          <Button
            type="button"
            ref={editButton}
            appearance="outline"
            onClick={() => setEditingPlan(true)}
          >
            {plan.run ? runCopy.edit : runCopy.schedule}
          </Button>
        </div>
      ) : null}
      <form
        ref={form}
        key={formVersion}
        hidden={editingPlan}
        className="card form-grid run-record-form"
        onSubmit={(event) => {
          event.preventDefault();
          save(event.currentTarget, editing);
        }}
      >
        <h2>{run ? "Edit your run" : "Record your completed run"}</h2>
        <TextField
          label="Date"
          name="date"
          type="date"
          defaultValue={day > today ? today : day}
          max={today}
          required
        />
        <TextField
          label="Duration · minutes"
          defaultValue={run?.minutes}
          name="minutes"
          type="number"
          min="1"
          max="1440"
          step="any"
          required
        />
        <TextField
          label="Distance · km"
          defaultValue={run?.distanceKm}
          name="distance"
          type="number"
          min="0"
          max="500"
          step="0.01"
          required
        />
        <TextField
          label="Notes"
          defaultValue={run?.notes}
          name="notes"
          maxLength={2000}
        />
        {status && (
          <EditConflict
            status={status}
            noun="run"
            current={
              saved
                ? `${formatDate(saved.date)} · ${saved.minutes} min · ${saved.distanceKm} km`
                : undefined
            }
            onKeepMine={() => {
              const next = savedVersion();
              if (!next) return;
              setEditing(next);
              setChecked(undefined);
              if (form.current) save(form.current, next);
            }}
            onUseCurrent={() => {
              setEditing(savedVersion());
              setChecked(undefined);
              setFormVersion((value) => value + 1);
            }}
            onSaveAsNew={() => {
              if (form.current) save(form.current, undefined);
            }}
          />
        )}
        <Button type="submit" appearance="primary" disabled={Boolean(status)}>
          {run ? "Save run changes" : "Save run"}
        </Button>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
function Unavailable({ title }: { title: string }) {
  const { date, today } = useAccount();
  return (
    <section>
      <h1>{title}</h1>
      <p>Open your current plan from your week.</p>
      <Button render={<Link to="/" search={dateSearch(date, today)} />}>
        Back to week
      </Button>
    </section>
  );
}
