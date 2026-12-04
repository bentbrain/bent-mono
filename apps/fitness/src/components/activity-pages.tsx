import { legacyWorkoutInputKey, workoutInputKey } from "../storage-keys";
import { workoutCompletedTitle } from "@bent/fitness-contracts/ket";
import { Ket } from "./ket";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button, buttonVariants } from "@bent/ui/sdk/button";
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
  regularSessionId,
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
  planRoutine,
  runSessionLink,
  sessionCopy,
  workoutPlanResultId,
  workoutSessionLink,
} from "@bent/fitness-contracts/week";
import { RunPlanEditor, RunSteps } from "./run-plan";
import { EditConflict, editStatus } from "./record-edit";
import type { Opened } from "./record-edit";
import { cn } from "@bent/ui/utils";
import { Card, CardHeader, CardTitle, cardVariants } from "./ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyMedia } from "./ui/empty";
import { backLinkClass, Page, PageHeader, PageTitle } from "./ui/page";
import { onInk } from "./ui/tone";
import { textLinkVariants } from "./ui/text-link";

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
  const plan = planRoutine(settings, date, routineId, sessionId);
  if (!plan) return <Unavailable title="Plan unavailable" />;
  const { routine, intro } = plan;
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
  const link = (recordedFor: string) =>
    workoutSessionLink(
      settings,
      date,
      recordedFor,
      routine.id,
      sessionId,
      sync.records,
      sync.storedContract,
    );
  const label =
    date > today
      ? "Do this workout today"
      : date < today
        ? `Log workout for ${formatDate(date)}`
        : "Start workout";
  return (
    <Page data-feedback-private data-feedback-redact>
      <PageHeader>
        <div className="grid gap-2">
          <BackToWeek date={date} />
          <PageTitle
            eyebrow={`Workout plan · ${formatDate(date)}${date === today ? " · Today" : date > today ? " · Planned" : ""}`}
            description={`About ${sessionMinutes(routine, intro)} min · ${routine.exercises.length} exercises · ${intro ? "Introduction · up to 2 sets each" : "Full session"}`}
          >
            {routine.name}
          </PageTitle>
        </div>
      </PageHeader>
      <Card
        tone="accent"
        data-slot="plan-summary"
        className="gap-2 text-[0.9375rem]"
      >
        <p className="m-0">
          Warm up for 5 minutes, then do light practice sets. Keep 2–3 reps in
          reserve. {loadNote(routine.exercises, settings.units)}
        </p>
        {recordedId && (
          <p className="m-0">
            You recorded {routine.name} for {formatDate(date)}.{" "}
            <Button
              className={textLinkVariants()}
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
      </Card>
      <div className="grid gap-3">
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
            <Card
              as="article"
              data-slot="plan-exercise"
              className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-x-3.5 gap-y-3 lg:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-4"
              key={`${exercise.id}:${index}`}
            >
              <div className="[&>*]:w-16 lg:[&>*]:w-24">
                <ExerciseThumb id={exercise.id} />
              </div>
              <div className="grid content-start justify-items-start gap-1.5">
                <h2 className="m-0 flex items-baseline gap-2 text-card-title">
                  <span className="inline-grid h-7 min-w-7 flex-none place-items-center rounded-full bg-muted px-1.5 text-meta font-bold text-secondary-foreground tabular-nums">
                    {String(index + 1).padStart(2, "0")}
                  </span>{" "}
                  {exercise.name}
                </h2>
                <p className="m-0 text-sm text-muted-foreground tabular-nums">
                  {prescriptionText(exercise)}
                </p>
                <ExerciseHelp id={exercise.id} prescription={exercise} />
              </div>
              <div className="col-span-full grid gap-1 rounded-md bg-muted px-3 py-2.5 text-sm lg:col-auto">
                <p className="m-0 text-secondary-foreground">
                  Last time:{" "}
                  {previous
                    ? previous.sets
                        .map((set) =>
                          setResult(set, previous.prescription, settings.units),
                        )
                        .join(" · ")
                    : "Your first recorded session"}
                </p>
                <p className="m-0 font-semibold text-done-soft-foreground">
                  {advice.text}
                  {loadWording(exercise, settings.units).weighed &&
                  advice.loadKg !== null
                    ? ` Suggested load: ${displayLoad(advice.loadKg, settings.units)} ${loadWording(exercise, settings.units).unit}.`
                    : ""}
                </p>
              </div>
            </Card>
          );
        })}
      </div>
      <div
        data-slot="plan-actions"
        data-tone="ink"
        className="sticky bottom-[calc(var(--tabbar)+env(safe-area-inset-bottom)+0.5rem)] z-10 flex flex-wrap items-center gap-2 rounded-lg border border-ink-border bg-ink p-3 text-ink-foreground shadow-lift lg:bottom-4 [&>[data-slot=action-note]]:basis-full [&>a]:flex-auto lg:[&>a]:flex-none [&>button]:flex-auto lg:[&>button]:flex-none"
      >
        {active ? (
          <>
            <p data-slot="action-note" className={actionNote}>
              You have a workout in progress.
            </p>
            <Button
              className={buttonVariants({ appearance: "primary" })}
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
              onClick={() => start(routine, workoutDate, link(workoutDate))}
            >
              {starting ? "Opening workout…" : label}
            </Button>
            {date < today && (
              <Button
                appearance="outline"
                className={onInk.outline}
                disabled={starting}
                onClick={() => start(routine, today, link(today))}
              >
                Do this workout today
              </Button>
            )}
            {date !== today && (
              <p data-slot="action-note" className={actionNote}>
                {date > today
                  ? `This starts ${routine.name} now and records it for today, ${formatDate(today)}.${workoutIntro === intro ? "" : workoutIntro ? " Today is in your introduction weeks, so each exercise has up to 2 sets." : " Today uses full sets."}`
                  : `Log workout opens a workout dated ${formatDate(date)} for results you have already done. Do this workout today records it for ${formatDate(today)}.`}
              </p>
            )}
          </>
        )}
      </div>
    </Page>
  );
}

const actionNote = "m-0 px-1 text-meta text-ink-muted";

/** The link back to the week on the screen's date. */
function BackToWeek({ date }: { date: string }) {
  const { today } = useAccount();
  return (
    <Button
      className={backLinkClass}
      render={<Link to="/" search={dateSearch(date, today)} />}
    >
      <Icon name="back" size={16} /> Back to week
    </Button>
  );
}

export function WorkoutScreen({ workoutId }: { workoutId: string }) {
  const { sync, settings, today, owner } = useAccount();
  const navigate = useNavigate();
  const entry = sync.records.find((record) => record.id === workoutId);
  const finished = entry?.data.kind === "workout" && entry.data.finishedAt;
  useEffect(() => {
    // Values typed on this device are no longer needed once a workout is finished.
    if (!finished) return;
    localStorage.removeItem(workoutInputKey(owner, workoutId));
    localStorage.removeItem(legacyWorkoutInputKey(owner, workoutId));
  }, [finished, owner, workoutId]);
  if (!entry || entry.data.kind !== "workout")
    return <Unavailable title="Workout unavailable" />;
  const workoutDate = entry.data.date;
  if (entry.data.finishedAt)
    return (
      <Page>
        <Card
          tone="ink"
          className="justify-items-center gap-4 px-6 py-10 text-center sm:py-12"
        >
          <Ket expression="celebrate" motion size={104} appearance="dark" />
          <h1 className="m-0 text-page-title">{workoutCompletedTitle}</h1>
          <p className="m-0 max-w-prose text-ink-muted">
            View your results in History. Check the save status before closing
            the app.
          </p>
          <Button
            className={buttonVariants({ appearance: "primary" })}
            render={
              <Link to="/history" search={dateSearch(workoutDate, today)} />
            }
          >
            Open history
          </Button>
        </Card>
      </Page>
    );
  return (
    <WorkoutEditor
      entry={{ ...entry, data: entry.data }}
      settings={settings}
      sync={sync}
      back={<BackToWeek date={workoutDate} />}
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
  const datedSessionId = sessionId === regularSessionId ? undefined : sessionId;
  const runLink = runSessionLink(
    settings,
    day,
    sessionId,
    sync.records,
    sync.storedContract,
  );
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
      ...(values.get("date") !== day
        ? { unplanned: target?.data.unplanned }
        : target
          ? {
              unplanned: target.data.unplanned,
              planSessionId: target.data.planSessionId,
            }
          : runLink),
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
    <Page data-feedback-private data-feedback-redact>
      <PageHeader>
        <div className="grid gap-2">
          <BackToWeek date={day} />
          <PageTitle
            eyebrow={`${run ? "Recorded run" : "Run plan"} · ${formatDate(day)}`}
            description={
              !run && plan.type === "run" && !plan.run && !editingPlan
                ? runCopy.easy
                : undefined
            }
          >
            {run
              ? "Run"
              : ((addSession ? undefined : plan.run?.name) ??
                (editPlan || addSession ? "Run" : "Easy run"))}
          </PageTitle>
        </div>
      </PageHeader>
      {!run && plan.run && !editingPlan && (
        <Card as="section">
          <CardHeader>
            <CardTitle level="h2" className="text-section-title">
              {runCopy.steps}
            </CardTitle>
          </CardHeader>
          <RunSteps run={plan.run} />
        </Card>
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
        <div className="flex flex-wrap gap-2">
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
        className={cn(
          cardVariants(),
          "grid gap-4 sm:grid-cols-2 [&>[role=alert]]:col-span-full [&>h2]:col-span-full",
        )}
        onSubmit={(event) => {
          event.preventDefault();
          save(event.currentTarget, editing);
        }}
      >
        <h2 className="m-0 text-section-title">
          {run ? "Edit your run" : "Record your completed run"}
        </h2>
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
        <Button
          type="submit"
          appearance="primary"
          className="w-full sm:col-span-full sm:w-fit"
          disabled={Boolean(status)}
        >
          {run ? "Save run changes" : "Save run"}
        </Button>
        {error && (
          <p
            className="m-0 text-meta font-semibold text-missed-soft-foreground"
            role="alert"
          >
            {error}
          </p>
        )}
      </form>
    </Page>
  );
}
function Unavailable({ title }: { title: string }) {
  const { date, today } = useAccount();
  return (
    <Page>
      <Empty className="py-12">
        <EmptyMedia>
          <Icon name="week" />
        </EmptyMedia>
        <h1 className="m-0 text-section-title">{title}</h1>
        <EmptyDescription>
          Open your current plan from your week.
        </EmptyDescription>
        <EmptyContent>
          <Button
            className={buttonVariants({ appearance: "outline" })}
            render={<Link to="/" search={dateSearch(date, today)} />}
          >
            Back to week
          </Button>
        </EmptyContent>
      </Empty>
    </Page>
  );
}
