import {
  formatRunSummaryStats,
  runningContract,
  runCopy,
  runTimeline,
} from "@bent/fitness-contracts/running";
import { sessionName } from "@bent/fitness-contracts/week";
import { dayKet } from "@bent/fitness-contracts/ket";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button, buttonVariants } from "@bent/ui/sdk/button";
import {
  addDays,
  completedActivity,
  dateSearch,
  effectivePrescription,
  formatDate,
  formatShortDate,
  multipleSessionsContract,
  mondayOf,
  nextSession,
  regularSessionId,
  sessionMinutes,
  settingsId,
  totals,
} from "@bent/fitness-contracts/domain";
import type { RecordEntry } from "@bent/fitness-contracts/domain";
import { elapsedSeconds, formatDuration } from "@bent/fitness-contracts/timing";
import { weeklySummary } from "@bent/fitness-contracts/progress";
import {
  dayCards,
  dayInfo,
  daySessionLimitReached,
  planProgress,
  recordedText,
  removableDaySessions,
  removeDaySession,
  saveExtraSession,
  sessionCopy,
  unmatchedRecordedText,
  unmatchedResults,
} from "@bent/fitness-contracts/week";
import { useAccount } from "./account-context";
import { ProposalNotice } from "./plan-proposal";
import { RunTimelineBar } from "./run-plan";
import { DateBar } from "./date-bar";
import { ExerciseHelp, ExerciseThumb, prescriptionText } from "./exercises";
import { Icon } from "./icons";
import { PageTitle } from "./page-title";
import { useStartWorkout } from "./start-workout";

import { ReorganiseWeek } from "./reorganise-week";

/** Splits "Strength A" into "Strength" and "A" for the narrow week board. */
function boardLabel(type: string, name: string) {
  if (type === "rest") return ["Rest", ""];
  if (type === "run") return ["Run", ""];
  const match = /^Strength\s+(.+)$/.exec(name);
  return match ? ["Strength", match[1] ?? ""] : [name, ""];
}

export function WeekScreen() {
  const { sync, date, settings, today } = useAccount();
  const monday = mondayOf(date);
  const workout = useStartWorkout();
  const info = dayInfo(settings, completedActivity(sync.records), date, today);
  const visible = dayCards(info, date, workout.active?.data);
  const unmatched = unmatchedRecordedText(info, date, today);
  return (
    <section className="week-screen" data-feedback-private data-feedback-redact>
      <header className="page-head">
        <PageTitle
          expression={dayKet(workout.active ? "inProgress" : info.state)}
        >
          Your week
        </PageTitle>
        <p className="subtitle">{settings.goal}</p>
      </header>
      <ProposalNotice />
      <DateBar path="/" />
      <div className="week-card">
        <WeekBoard monday={monday} />
        <div className="week-card-foot">
          <p className="board-legend" aria-hidden="true">
            <span>
              <i className="mark state-done" />
              Done
            </span>
            <span>
              <i className="mark state-planned" />
              Planned
            </span>
            <span>
              <i className="mark state-missed" />
              Not recorded
            </span>
            <span>
              <i className="mark state-rest" />
              Rest
            </span>
          </p>
          <ReorganiseWeek monday={monday} />
        </div>
      </div>
      <div className="week-main">
        {date >= today && sync.storedContract >= multipleSessionsContract && (
          <SessionActions key={date} day={date} />
        )}
        {workout.active && <ResumePanel record={workout.active} />}
        {visible.map((card, index) => (
          <DayPanel
            key={card.plan.id ?? "day"}
            day={date}
            info={card}
            recorded={index === 0 ? recordedText(info, date, today) : null}
            showExercises={info.sessions.length <= 1}
            workout={workout}
          />
        ))}
        {unmatched && (
          <RecordedPanel
            day={date}
            text={unmatched}
            resultIds={unmatchedResults(info).map(({ recordId }) => recordId)}
          />
        )}
      </div>
      <WeekTotals monday={monday} records={sync.records} />
    </section>
  );
}

function WeekBoard({ monday }: { monday: string }) {
  const { settings, sync, today, date } = useAccount();
  const activity = completedActivity(sync.records);
  return (
    <nav className="week-board" aria-label="Training week">
      <div className="board-head">
        <Button
          className="icon-button"
          render={
            <Link
              to="/"
              search={dateSearch(addDays(date, -7), today)}
              activeOptions={{ exact: true }}
            />
          }
        >
          <Icon name="back" />
          <span className="visually-hidden">Previous week</span>
        </Button>
        <p className="board-range">
          {formatShortDate(monday)} – {formatShortDate(addDays(monday, 6))}
        </p>
        <Button
          className="icon-button"
          render={
            <Link
              to="/"
              search={dateSearch(addDays(date, 7), today)}
              activeOptions={{ exact: true }}
            />
          }
        >
          <span className="visually-hidden">Next week</span>
          <Icon name="forward" />
        </Button>
      </div>
      <ol className="board-days">
        {Array.from({ length: 7 }, (_, index) => {
          const day = addDays(monday, index);
          const info = dayInfo(settings, activity, day, today);
          const multiple = info.sessions.length > 1;
          const [kind, detail] = multiple
            ? [info.name, ""]
            : boardLabel(info.plan.type, info.name);
          const weekday = formatShortDate(day).split(" ")[0];
          return (
            <li key={day}>
              <Button
                className={`board-day type-${info.plan.type} state-${info.state}${day === today ? " is-today" : ""}`}
                render={
                  <Link
                    to="/"
                    search={dateSearch(day, today)}
                    activeOptions={{ exact: true }}
                    aria-current={day === date ? "page" : undefined}
                    aria-label={`${formatDate(day)}${day === today ? ", today" : ""}: ${info.name}, ${info.status}`}
                  />
                }
              >
                <span className="day-name">{weekday}</span>
                <span className="day-number">{Number(day.slice(8))}</span>
                <span
                  className={`day-kind${!multiple && (info.plan.type === "run" || detail) ? " has-icon" : ""}`}
                >
                  {!multiple && info.plan.type !== "rest" && (
                    <Icon
                      name={info.plan.type === "run" ? "run" : "exercises"}
                      size={16}
                    />
                  )}
                  <span
                    className={multiple ? "day-session-label" : "kind-word"}
                  >
                    {kind}
                  </span>
                  {multiple && (
                    <span className="day-session-count">
                      {info.sessions.length}×
                    </span>
                  )}
                  {detail && <b>{detail}</b>}
                </span>
                <i className={`mark state-${info.state}`}>
                  {info.state === "done" ? (
                    <Icon name="check" size={12} />
                  ) : info.state === "missed" ? (
                    <Icon name="minus" size={12} />
                  ) : null}
                </i>
              </Button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function ResumePanel({ record }: { record: RecordEntry }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (record.data.kind !== "workout") return null;
  const sets = record.data.exercises.flatMap((exercise) => exercise.sets);
  const handled = sets.filter((set) => set.done || set.skipped).length;
  return (
    <aside className="now-panel is-active active-workout">
      <p className="now-label">
        <span className="status-pill">Workout in progress</span>{" "}
        {formatDate(record.data.date)}
      </p>
      <h2>{record.data.name}</h2>
      <p className="now-meta">
        <span role="timer" aria-label="Elapsed time">
          {formatDuration(elapsedSeconds(record.data.startedAt, now))}
        </span>
        <span>
          {handled}/{sets.length} sets handled
        </span>
      </p>
      <div className="meter" aria-hidden="true">
        <span style={{ width: `${(handled / sets.length) * 100}%` }} />
      </div>
      <div className="now-actions">
        <Button
          className={buttonVariants({ appearance: "primary" })}
          render={<Link to="/workout" search={{ workoutId: record.id }} />}
        >
          Resume workout
        </Button>
      </div>
    </aside>
  );
}

/**
 * Results recorded on the day that no session card shows, such as an Apple
 * Health run on a strength day. View results opens the one result, or the
 * day when there are several.
 */
function RecordedPanel({
  day,
  text,
  resultIds,
}: {
  day: string;
  text: string;
  resultIds: string[];
}) {
  const { today } = useAccount();
  return (
    <article className="now-panel" data-testid="recorded-panel">
      <p>{text}</p>
      <div className="now-actions">
        <Button
          className={buttonVariants({ appearance: "outline" })}
          render={
            <Link
              to="/history"
              search={dateSearch(day, today)}
              hash={
                resultIds.length === 1 ? `result-${resultIds[0]}` : undefined
              }
            />
          }
        >
          View results
        </Button>
      </div>
    </article>
  );
}

function DayPanel({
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
  const { sync, settings, today } = useAccount();
  const { plan } = info;
  const linkedId =
    plan.id ??
    (sync.storedContract >= multipleSessionsContract
      ? regularSessionId
      : undefined);
  const label = day === today ? "Today" : formatDate(day);
  const upcoming = nextSession(settings, day, sync.records);
  const following = upcoming && upcoming.date !== day ? upcoming : undefined;
  const followingId =
    following?.plan.id ??
    (sync.storedContract >= multipleSessionsContract
      ? regularSessionId
      : undefined);
  const routine = plan.type === "strength" ? plan.routine : undefined;
  const done = info.state === "done";
  const results = (
    <Button
      className={buttonVariants({ appearance: "outline" })}
      render={
        <Link
          to="/history"
          search={dateSearch(day, today)}
          hash={info.resultId ? `result-${info.resultId}` : undefined}
        />
      }
    >
      View results
    </Button>
  );
  const next = following && (
    <p className="now-next">
      Next: {formatDate(following.date)} ·{" "}
      {following.plan.type === "strength" && following.plan.routine ? (
        <Button
          // Apart from that day's own link, which also names the routine.
          aria-label={`${following.plan.routine.name}, next on ${formatDate(following.date)}`}
          render={
            <Link
              to="/plan"
              search={{
                date: following.date,
                routineId: following.plan.routine.id,
                sessionId: followingId,
              }}
            />
          }
        >
          {following.plan.routine.name}
        </Button>
      ) : (
        <Button
          aria-label={`${sessionName(following.plan)}, next on ${formatDate(following.date)}`}
          render={
            <Link
              to="/run"
              search={{
                date: following.date,
                sessionId: followingId,
              }}
            />
          }
        >
          {sessionName(following.plan)}
        </Button>
      )}
    </p>
  );
  return (
    <>
      <article className={`now-panel state-${info.state}`}>
        <p className="now-label">
          {label} <span className="status-pill">{info.status}</span>
        </p>
        <h2>{info.name}</h2>
        {done ? null : routine ? (
          <>
            <p className="now-meta">
              <span>About {sessionMinutes(routine, plan.intro)} min</span>
              <span>{routine.exercises.length} exercises</span>
              <span>
                {plan.intro ? "Introduction · up to 2 sets" : "Full sets"}
              </span>
            </p>
            <div className="now-actions">
              {day === today && (
                <Button
                  className={buttonVariants({ appearance: "primary" })}
                  disabled={starting || Boolean(active)}
                  onClick={() => start(routine, today, linkedId)}
                >
                  {starting ? "Opening workout…" : "Start workout"}
                </Button>
              )}
              <Button
                className={buttonVariants({
                  appearance: day === today ? "outline" : "primary",
                })}
                render={
                  <Link
                    to="/plan"
                    search={{
                      date: day,
                      routineId: routine.id,
                      sessionId: linkedId,
                    }}
                  />
                }
              >
                View workout plan
              </Button>
            </div>
            {day < today && (
              <p className="now-note">
                Not recorded. Open the plan to log it for this date or do it
                today.
              </p>
            )}
          </>
        ) : plan.type === "run" ? (
          (() => {
            const timeline = plan.run ? runTimeline(plan.run) : undefined;
            const stats = timeline ? formatRunSummaryStats(timeline) : "";
            return (
              <>
                {timeline ? (
                  <div className="day-run-preview">
                    {stats && <p className="now-meta">{stats}</p>}
                    <RunTimelineBar
                      timeline={timeline}
                      size="compact"
                      showFormula
                    />
                  </div>
                ) : (
                  <p>{runCopy.easy}</p>
                )}
                <div className="now-actions">
                  <Button
                    className={buttonVariants({ appearance: "primary" })}
                    render={
                      <Link
                        to="/run"
                        search={{
                          date: day,
                          sessionId: linkedId,
                        }}
                      />
                    }
                  >
                    {plan.run ||
                    day > today ||
                    (day === today && sync.storedContract >= runningContract)
                      ? "View run plan"
                      : "Record run"}
                  </Button>
                </div>
              </>
            );
          })()
        ) : (
          <>
            <p>
              {upcoming
                ? "A recovery day. Light walking is fine."
                : "No training days are scheduled. Choose days in Repeating week."}
            </p>
            {day >= today && sync.storedContract >= runningContract && (
              <div className="now-actions">
                <Button
                  appearance="outline"
                  render={
                    <Link
                      to="/run"
                      search={{ ...dateSearch(day, today), editPlan: true }}
                    />
                  }
                >
                  {runCopy.schedule}
                </Button>
              </div>
            )}
            {next}
            {day <= today && (
              <div className="now-actions">
                <Button
                  className={buttonVariants({ appearance: "outline" })}
                  render={<Link to="/run" search={dateSearch(day, today)} />}
                >
                  Record an unscheduled run
                </Button>
              </div>
            )}
          </>
        )}
        {(recorded || done) && (
          <>
            {recorded && <p>{recorded}</p>}
            <div className="now-actions">{results}</div>
            {done && next}
          </>
        )}
      </article>
      {showExercises && routine && !done && (
        <section className="agenda" aria-label={`${routine.name} exercises`}>
          <h2 className="section-label">{routine.name} exercises</h2>
          <ol className="agenda-list">
            {routine.exercises.map((exercise, index) => (
              <li className="agenda-item" key={`${exercise.id}:${index}`}>
                <ExerciseThumb id={exercise.id} />
                <span>
                  <strong>{exercise.name}</strong>
                  <small>
                    {prescriptionText(
                      effectivePrescription(exercise, plan.intro),
                    )}
                  </small>
                </span>
                <ExerciseHelp
                  id={exercise.id}
                  prescription={effectivePrescription(exercise, plan.intro)}
                />
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

function SessionActions({ day }: { day: string }) {
  const { settings, sync, today } = useAccount();
  const [mode, setMode] = useState<"add" | "edit" | null>(null);
  const [error, setError] = useState("");
  const removable = removableDaySessions(settings, day, today, sync.records);
  const full = daySessionLimitReached(settings, day);
  function toggle(next: "add" | "edit") {
    setError("");
    setMode(mode === next ? null : next);
  }
  function remove(choice: (typeof removable)[number]) {
    const latest = sync.latest(settingsId);
    if (latest?.data?.kind !== "settings") return setError(sessionCopy.failed);
    const result = removeDaySession(
      latest.data,
      day,
      today,
      sync.records,
      choice,
    );
    if ("error" in result) setError(result.error);
    else if (!sync.put(result.settings, settingsId, latest.revision))
      setError(sessionCopy.failed);
    else setError("");
  }
  function add(routine?: (typeof settings.routines)[number]) {
    const latest = sync.latest(settingsId);
    if (latest?.data?.kind !== "settings") return setError(sessionCopy.failed);
    const current =
      routine && latest.data.routines.find(({ id }) => id === routine.id);
    if (routine && !current) return setError(sessionCopy.unavailable);
    const id = crypto.randomUUID();
    const result = saveExtraSession(latest.data, day, today, sync.records, {
      add: current
        ? { id, type: "strength", routine: current }
        : { id, type: "run" },
    });
    if ("error" in result) setError(result.error);
    else if (!sync.put(result.settings, settingsId, latest.revision))
      setError(sessionCopy.failed);
    else {
      setMode(null);
      setError("");
    }
  }
  return (
    <div className="day-session-actions">
      <div className="now-actions">
        <Button
          appearance="outline"
          aria-expanded={mode === "add"}
          onClick={() => toggle("add")}
        >
          {sessionCopy.add}
        </Button>
        {removable.length > 0 && (
          <Button
            appearance="outline"
            aria-expanded={mode === "edit"}
            onClick={() => toggle("edit")}
          >
            {sessionCopy.edit}
          </Button>
        )}
      </div>
      {mode === "edit" && removable.length > 0 && (
        <section className="card form-grid" aria-label={sessionCopy.edit}>
          <div className="now-actions">
            {removable.map((choice) => (
              <Button
                key={choice.id}
                appearance="outline"
                data-agent-confirm={`Removes ${choice.name} from ${formatDate(day)}`}
                onClick={() => remove(choice)}
              >
                {sessionCopy.remove(choice.name)}
              </Button>
            ))}
          </div>
          {error && <p role="alert">{error}</p>}
        </section>
      )}
      {mode === "add" && (
        <section className="card form-grid" aria-label={sessionCopy.add}>
          {full ? (
            <p>{sessionCopy.limit}</p>
          ) : (
            <>
              <h2>{sessionCopy.addStrength}</h2>
              <div className="now-actions">
                {settings.routines.map((routine) => (
                  <Button
                    key={routine.id}
                    appearance="outline"
                    onClick={() => add(routine)}
                  >
                    {routine.name}
                  </Button>
                ))}
              </div>
              <div className="now-actions">
                <Button appearance="outline" onClick={() => add()}>
                  {sessionCopy.addRun}
                </Button>
                <Button
                  appearance="outline"
                  render={
                    <Link
                      to="/run"
                      search={{ ...dateSearch(day, today), addSession: true }}
                    />
                  }
                >
                  {sessionCopy.addStructuredRun}
                </Button>
              </div>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </div>
  );
}

/** A check once the week's plan is met, otherwise a bar of the sessions done. */
function PlanProgress({
  value,
}: {
  value: { done: number; planned: number; plannedDone?: number };
}) {
  const progress = planProgress(value);
  if (!progress) return null;
  return progress.met ? (
    <span className="plan-met" aria-hidden="true">
      <Icon name="check" size={14} />
    </span>
  ) : (
    <span className="plan-meter" aria-hidden="true">
      <span style={{ width: `${Math.round(progress.fraction * 100)}%` }} />
    </span>
  );
}

function WeekTotals({
  monday,
  records,
}: {
  monday: string;
  records: RecordEntry[];
}) {
  const { settings, today, date } = useAccount();
  const summary = weeklySummary(settings, records, monday, 1)[0];
  const strength = summary?.strength ?? { done: 0, planned: 0 };
  const runs = summary?.runs ?? { done: 0, planned: 0 };
  const food = totals(records, date);
  return (
    <section className="week-totals" aria-label="Week totals">
      <h2 className="section-label">This week</h2>
      <dl className="tally">
        {[
          { name: "Strength", value: strength },
          { name: "Runs", value: runs },
        ].map(({ name, value }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              <strong>{value.plannedDone ?? value.done}</strong> of{" "}
              {value.planned} planned
              <PlanProgress value={value} />
            </dd>
          </div>
        ))}
        <div>
          <dt>Food · {date === today ? "today" : formatShortDate(date)}</dt>
          <dd>
            <Button
              render={<Link to="/food" search={dateSearch(date, today)} />}
            >
              <strong>{Math.round(food.calories)}</strong> of{" "}
              {settings.calories} kcal · {Math.round(food.protein)} of{" "}
              {settings.protein} g protein
            </Button>
          </dd>
        </div>
      </dl>
      <p className="rotation-note">
        Repeating strength days take turns through{" "}
        {settings.routines.map((routine) => routine.name).join(", ")} in
        calendar order. Reorganised sessions keep their chosen routine.{" "}
        <Button render={<Link to="/schedule" search={{}} />}>
          Edit repeating week
        </Button>
      </p>
    </section>
  );
}
