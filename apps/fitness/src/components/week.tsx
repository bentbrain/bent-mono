import {
  formatRunSummaryStats,
  runningContract,
  runCopy,
  runTimeline,
} from "@bent/fitness-contracts/running";
import { sessionName } from "@bent/fitness-contracts/week";
import { dayKet } from "@bent/fitness-contracts/ket";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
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
  unmatchedRecordedText,
  unmatchedResults,
  removableDaySessions,
  removeDaySession,
  saveExtraSession,
  sessionCopy,
} from "@bent/fitness-contracts/week";
import { useAccount } from "./account-context";
import { ProposalNotice } from "./plan-proposal";
import { RunTimelineBar } from "./run-plan";
import { DateBar } from "./date-bar";
import { ExerciseHelp, ExerciseThumb, prescriptionText } from "./exercises";
import { Icon } from "./icons";
import { useStartWorkout } from "./start-workout";

import { ReorganiseWeek } from "./reorganise-week";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@bent/ui/utils";
import type { DayState } from "@bent/fitness-contracts/week";
import { Badge } from "./ui/badge";
import { Card, CardHeader, CardTitle } from "./ui/card";
import {
  ItemGroup,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "./ui/item";
import { Page, PageHeader, PageTitle } from "./ui/page";
import { ProgressBar } from "./ui/progress-bar";
import { Section, SectionHeader, SectionTitle } from "./ui/section";
import { StatFigure, StatLabel, StatValue } from "./ui/stat";
import { textLinkVariants } from "./ui/text-link";
import { onInk } from "./ui/tone";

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
    <Page
      className="lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-x-8"
      data-feedback-private
      data-feedback-redact
    >
      <PageHeader className="lg:col-span-full">
        <PageTitle
          ket={dayKet(workout.active ? "inProgress" : info.state)}
          description={settings.goal}
        >
          Your week
        </PageTitle>
      </PageHeader>
      <div className="empty:hidden lg:col-span-full">
        <ProposalNotice />
      </div>
      <div className="grid gap-4 lg:col-span-full">
        <DateBar path="/" />
        <Card className="gap-3 p-3 sm:p-4">
          <WeekBoard monday={monday} />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-3">
            <p
              className="m-0 flex flex-wrap gap-x-3.5 gap-y-1.5 text-xs text-muted-foreground"
              aria-hidden="true"
            >
              {legend.map(([state, name]) => (
                <span key={state} className="inline-flex items-center gap-1.5">
                  <StateMark state={state} size="legend" />
                  {name}
                </span>
              ))}
            </p>
            <ReorganiseWeek monday={monday} />
          </div>
        </Card>
      </div>
      <div data-slot="week-main" className="grid min-w-0 content-start gap-4">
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
    </Page>
  );
}

const legend = [
  ["done", "Done"],
  ["planned", "Planned"],
  ["missed", "Not recorded"],
  ["rest", "Rest"],
] as const;

/** A day's status as a small coloured mark: a check, a dash, a ring or a dot. */
const markVariants = cva(
  "inline-grid flex-none place-items-center rounded-full [&_svg]:stroke-3",
  {
    variants: {
      state: {
        done: "bg-done text-done-foreground",
        missed: "bg-missed text-missed-foreground",
        planned:
          "border-2 border-emphasis bg-card group-aria-[current=page]:border-volt-foreground group-aria-[current=page]:bg-transparent",
        rest: "bg-input group-aria-[current=page]:bg-volt-foreground",
      },
      size: { board: "size-4.5", legend: "size-3" },
    },
    compoundVariants: [
      { state: "rest", class: "size-1.5" },
      { state: "planned", size: "legend", class: "border-[1.5px]" },
    ],
    defaultVariants: { size: "board" },
  },
);

function StateMark({
  state,
  size,
  className,
}: VariantProps<typeof markVariants> & {
  state: DayState;
  className?: string;
}) {
  return (
    <i
      data-slot="state-mark"
      className={cn(markVariants({ state, size }), className)}
    >
      {size !== "legend" && state === "done" ? (
        <Icon name="check" size={12} />
      ) : size !== "legend" && state === "missed" ? (
        <Icon name="minus" size={12} />
      ) : null}
    </i>
  );
}

const weekStepClass = cn(
  buttonVariants({ appearance: "ghost", size: "icon" }),
  "size-9 bg-muted hover:bg-secondary",
);

/**
 * A day on the week board. The day shown below is volt with ink text; today's
 * date sits in an ink circle (volt in dark mode).
 */
const dayTileVariants = cva(
  "group relative flex min-h-27 min-w-0 flex-1 flex-col items-center gap-1 rounded-md border px-px pt-2 pb-2.5 text-center text-foreground no-underline transition-colors hover:border-border-strong aria-[current=page]:z-1 aria-[current=page]:border-volt aria-[current=page]:bg-volt aria-[current=page]:text-volt-foreground aria-[current=page]:shadow-lift sm:min-h-29 sm:pt-2.5 lg:min-h-32 lg:px-1 lg:py-3",
  {
    variants: {
      state: {
        done: "border-done-border bg-done-soft",
        missed: "border-missed-border bg-missed-soft",
        planned: "border-border bg-muted",
        rest: "border-transparent bg-transparent text-muted-foreground",
      },
    },
  },
);

function WeekBoard({ monday }: { monday: string }) {
  const { settings, sync, today, date } = useAccount();
  const activity = completedActivity(sync.records);
  return (
    <nav
      data-slot="week-board"
      className="grid gap-3"
      aria-label="Training week"
    >
      <div className="flex items-center gap-2">
        <Button
          className={weekStepClass}
          render={
            <Link
              to="/"
              search={dateSearch(addDays(date, -7), today)}
              activeOptions={{ exact: true }}
            />
          }
        >
          <Icon name="back" />
          <span className="sr-only">Previous week</span>
        </Button>
        <p className="m-0 flex-1 text-center text-card-title font-bold tabular-nums">
          {formatShortDate(monday)} – {formatShortDate(addDays(monday, 6))}
        </p>
        <Button
          className={weekStepClass}
          render={
            <Link
              to="/"
              search={dateSearch(addDays(date, 7), today)}
              activeOptions={{ exact: true }}
            />
          }
        >
          <span className="sr-only">Next week</span>
          <Icon name="forward" />
        </Button>
      </div>
      <ol className="m-0 grid list-none grid-cols-7 gap-0.5 p-0 min-[360px]:gap-1 sm:gap-1.5">
        {Array.from({ length: 7 }, (_, index) => {
          const day = addDays(monday, index);
          const info = dayInfo(settings, activity, day, today);
          const multiple = info.sessions.length > 1;
          const [kind, detail] = multiple
            ? [info.name, ""]
            : boardLabel(info.plan.type, info.name);
          const weekday = formatShortDate(day).split(" ")[0];
          const hasIcon =
            !multiple && (info.plan.type === "run" || Boolean(detail));
          return (
            <li key={day} className="flex min-w-0">
              <Button
                className={dayTileVariants({ state: info.state })}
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
                <span
                  className={cn(
                    "text-[0.6875rem] font-bold tracking-wider text-muted-foreground uppercase group-aria-[current=page]:text-volt-foreground lg:text-xs",
                    day === today && "text-emphasis",
                  )}
                >
                  {weekday}
                </span>
                <span
                  className={cn(
                    "grid size-7.5 place-items-center rounded-full text-[1.0625rem] leading-none font-extrabold tabular-nums lg:size-9 lg:text-xl",
                    day === today &&
                      "bg-emphasis text-emphasis-foreground group-aria-[current=page]:bg-volt-foreground group-aria-[current=page]:text-volt",
                  )}
                >
                  {Number(day.slice(8))}
                </span>
                <span className="grid max-w-full justify-items-center text-[0.6875rem] leading-tight font-medium wrap-anywhere text-secondary-foreground group-aria-[current=page]:text-volt-foreground sm:text-xs lg:block lg:text-meta">
                  {!multiple && info.plan.type !== "rest" && (
                    <Icon
                      name={info.plan.type === "run" ? "run" : "exercises"}
                      size={16}
                      className={cn("hidden", hasIcon && "max-[479px]:block")}
                    />
                  )}
                  <span
                    className={
                      multiple
                        ? "hidden lg:inline"
                        : hasIcon
                          ? "max-[479px]:sr-only"
                          : undefined
                    }
                  >
                    {kind}
                  </span>
                  {multiple && (
                    <span className="lg:hidden">{info.sessions.length}×</span>
                  )}
                  {detail && (
                    <b className="text-meta font-bold text-foreground group-aria-[current=page]:text-volt-foreground sm:text-sm lg:ml-0.75">
                      {detail}
                    </b>
                  )}
                </span>
                <StateMark
                  state={info.state}
                  className={cn("mt-auto", info.state === "rest" && "mb-1.5")}
                />
              </Button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** The day's status as a badge with a dot, in its state's colour. */
function StatusBadge({
  state,
  children,
}: {
  state: DayState;
  children: string;
}) {
  return (
    <Badge
      variant={
        state === "done"
          ? "done"
          : state === "missed"
            ? "missed"
            : state === "rest"
              ? "secondary"
              : "accent"
      }
      className="gap-1.5 before:size-1.5 before:rounded-full before:bg-current in-data-[tone=ink]:border-transparent in-data-[tone=ink]:data-[state=planned]:bg-volt in-data-[tone=ink]:data-[state=planned]:text-volt-foreground in-data-[tone=ink]:data-[state=rest]:bg-ink-foreground/10 in-data-[tone=ink]:data-[state=rest]:text-ink-foreground"
      data-state={state}
    >
      {children}
    </Badge>
  );
}

/** Facts about a session, such as its length, as quiet chips. */
function MetaChips({ children }: { children: ReactNode }) {
  return (
    <p
      data-slot="session-meta"
      className={cn(
        "m-0 flex flex-wrap gap-1.5 text-meta font-semibold tabular-nums [&>span]:rounded-full [&>span]:bg-muted [&>span]:px-2.5 [&>span]:py-1 [&>span]:text-secondary-foreground",
        "in-data-[tone=ink]:[&>span]:bg-ink-foreground/10 in-data-[tone=ink]:[&>span]:text-ink-foreground",
      )}
    >
      {children}
    </p>
  );
}

const actionsClass = "flex flex-wrap gap-2 [&>*]:flex-auto sm:[&>*]:flex-none";
const noteClass = cn("m-0 text-meta text-muted-foreground", onInk.muted);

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
    <Card
      tone="ink"
      as="aside"
      data-slot="now-panel"
      className="gap-4 p-5 sm:p-6"
    >
      <p className="m-0 flex flex-wrap items-center gap-2 text-meta font-semibold text-ink-muted">
        <Badge
          variant="volt"
          className="gap-1.5 before:size-1.5 before:rounded-full before:bg-current"
        >
          Workout in progress
        </Badge>
        {formatDate(record.data.date)}
      </p>
      <h2 className="m-0 text-hero">{record.data.name}</h2>
      <p className="m-0 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span
          role="timer"
          aria-label="Elapsed time"
          className="text-section-title font-extrabold text-volt tabular-nums"
        >
          {formatDuration(elapsedSeconds(record.data.startedAt, now))}
        </span>
        <span className="text-meta text-ink-muted tabular-nums">
          {handled}/{sets.length} sets handled
        </span>
      </p>
      <ProgressBar value={handled / sets.length} />
      <div className={actionsClass}>
        <Button
          className={buttonVariants({ appearance: "primary" })}
          render={<Link to="/workout" search={{ workoutId: record.id }} />}
        >
          Resume workout
        </Button>
      </div>
    </Card>
  );
}

/**
 * Results recorded on the day that no session card shows, such as an Apple
 * Health run on a strength day. View results opens the first of them.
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
    <Card as="article" data-slot="recorded-panel" className="gap-3">
      <p className="m-0 text-secondary-foreground">{text}</p>
      <div className={actionsClass}>
        <Button
          className={buttonVariants({ appearance: "outline" })}
          render={
            <Link
              to="/history"
              search={dateSearch(day, today)}
              hash={resultIds[0] ? `result-${resultIds[0]}` : undefined}
              aria-label={`View results: ${text}`}
            />
          }
        >
          View results
        </Button>
      </div>
    </Card>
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
  const outline = cn(buttonVariants({ appearance: "outline" }), onInk.outline);
  const results = (
    <Button
      className={outline}
      render={
        <Link
          to="/history"
          search={dateSearch(day, today)}
          hash={info.resultId ? `result-${info.resultId}` : undefined}
          // Apart from the day's other results link, which names its results.
          // Without a matched result it opens the day in History.
          aria-label={
            info.resultId
              ? `View results for ${info.name}`
              : `View results for ${formatDate(day)}`
          }
        />
      }
    >
      View results
    </Button>
  );
  const next = following && (
    <p data-slot="now-next" className={noteClass}>
      Next: {formatDate(following.date)} ·{" "}
      {following.plan.type === "strength" && following.plan.routine ? (
        <Button
          className={textLinkVariants()}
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
          className={textLinkVariants()}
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
      <Card
        tone="ink"
        as="article"
        data-slot="now-panel"
        data-state={info.state}
        className="gap-4 p-5 sm:p-6"
      >
        <p className="m-0 flex flex-wrap items-center gap-2">
          <span className="text-eyebrow text-volt uppercase">{label}</span>{" "}
          <StatusBadge state={info.state}>{info.status}</StatusBadge>
        </p>
        <h2 className="m-0 text-hero">{info.name}</h2>
        {done ? null : routine ? (
          <>
            <MetaChips>
              <span>About {sessionMinutes(routine, plan.intro)} min</span>
              <span>{routine.exercises.length} exercises</span>
              <span>
                {plan.intro ? "Introduction · up to 2 sets" : "Full sets"}
              </span>
            </MetaChips>
            <div className={actionsClass}>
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
                className={
                  day === today
                    ? outline
                    : buttonVariants({ appearance: "primary" })
                }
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
              <p className={noteClass}>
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
                  <div data-slot="day-run-preview" className="grid gap-3">
                    {stats && (
                      <MetaChips>
                        <span>{stats}</span>
                      </MetaChips>
                    )}
                    <RunTimelineBar
                      timeline={timeline}
                      size="compact"
                      showFormula
                    />
                  </div>
                ) : (
                  <p
                    className={cn("m-0 text-secondary-foreground", onInk.muted)}
                  >
                    {runCopy.easy}
                  </p>
                )}
                <div className={actionsClass}>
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
            <p className={cn("m-0 text-secondary-foreground", onInk.muted)}>
              {upcoming
                ? "A recovery day. Light walking is fine."
                : "No training days are scheduled. Choose days in Repeating week."}
            </p>
            {day >= today && sync.storedContract >= runningContract && (
              <div className={actionsClass}>
                <Button
                  className={outline}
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
              <div className={actionsClass}>
                <Button
                  className={outline}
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
            {recorded && (
              <p className={cn("m-0 text-secondary-foreground", onInk.muted)}>
                {recorded}
              </p>
            )}
            <div className={actionsClass}>{results}</div>
            {done && next}
          </>
        )}
      </Card>
      {showExercises && routine && !done && (
        <Section aria-label={`${routine.name} exercises`}>
          <SectionHeader>
            <SectionTitle size="eyebrow">{routine.name} exercises</SectionTitle>
          </SectionHeader>
          <ItemGroup ordered>
            {routine.exercises.map((exercise, index) => (
              <Item key={`${exercise.id}:${index}`}>
                <ItemMedia>
                  <ExerciseThumb id={exercise.id} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{exercise.name}</ItemTitle>
                  <ItemDescription>
                    {prescriptionText(
                      effectivePrescription(exercise, plan.intro),
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ExerciseHelp
                    id={exercise.id}
                    prescription={effectivePrescription(exercise, plan.intro)}
                  />
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </Section>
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
  const errorText = error && (
    <p
      role="alert"
      className="m-0 text-meta font-semibold text-missed-soft-foreground"
    >
      {error}
    </p>
  );
  return (
    <div data-slot="day-session-actions" className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        <Button
          appearance="outline"
          size="sm"
          aria-expanded={mode === "add"}
          onClick={() => toggle("add")}
        >
          <Icon name="plus" size={16} />
          {sessionCopy.add}
        </Button>
        {removable.length > 0 && (
          <Button
            appearance="outline"
            size="sm"
            aria-expanded={mode === "edit"}
            onClick={() => toggle("edit")}
          >
            {sessionCopy.edit}
          </Button>
        )}
      </div>
      {mode === "edit" && removable.length > 0 && (
        <Card as="section" aria-label={sessionCopy.edit} className="gap-3">
          <div className="flex flex-wrap gap-2">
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
          {errorText}
        </Card>
      )}
      {mode === "add" && (
        <Card as="section" aria-label={sessionCopy.add} className="gap-3">
          {full ? (
            <p className="m-0">{sessionCopy.limit}</p>
          ) : (
            <>
              <CardHeader>
                <CardTitle level="h2">{sessionCopy.addStrength}</CardTitle>
              </CardHeader>
              <div className="flex flex-wrap gap-2">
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
              <div className="flex flex-wrap gap-2">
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
          {errorText}
        </Card>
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
    <span
      data-slot="plan-met"
      className="grid size-6 place-items-center rounded-full bg-done text-done-foreground [&_svg]:stroke-[2.6]"
      aria-hidden="true"
    >
      <Icon name="check" size={14} />
    </span>
  ) : (
    <ProgressBar value={progress.fraction} className="h-1.5" />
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
    <Section data-slot="week-totals" aria-label="Week totals">
      <SectionHeader>
        <SectionTitle size="eyebrow">This week</SectionTitle>
      </SectionHeader>
      <dl className="m-0 grid grid-cols-2 gap-3 lg:grid-cols-1">
        {[
          { name: "Strength", value: strength },
          { name: "Runs", value: runs },
        ].map(({ name, value }) => (
          <Card key={name} className="gap-2 p-4">
            <StatLabel>{name}</StatLabel>
            <StatValue>
              <StatFigure>
                <strong>{value.plannedDone ?? value.done}</strong> of{" "}
                {value.planned} planned
              </StatFigure>
              <PlanProgress value={value} />
            </StatValue>
          </Card>
        ))}
        <Card className="relative col-span-full gap-2 p-4 transition-colors has-[a:hover]:border-accent-border has-[a:hover]:bg-accent">
          <StatLabel>
            Food · {date === today ? "today" : formatShortDate(date)}
          </StatLabel>
          <StatValue>
            <Button
              className="text-inherit no-underline after:absolute after:inset-0 after:rounded-lg"
              render={<Link to="/food" search={dateSearch(date, today)} />}
            >
              <StatFigure>
                <strong>{Math.round(food.calories)}</strong> of{" "}
                {settings.calories} kcal · {Math.round(food.protein)} of{" "}
                {settings.protein} g protein
              </StatFigure>
            </Button>
          </StatValue>
        </Card>
      </dl>
      <p className="m-0 text-meta text-muted-foreground">
        Repeating strength days take turns through{" "}
        {settings.routines.map((routine) => routine.name).join(", ")} in
        calendar order. Reorganised sessions keep their chosen routine.{" "}
        <Button
          className={textLinkVariants()}
          render={<Link to="/schedule" search={{}} />}
        >
          Edit repeating week
        </Button>
      </p>
    </Section>
  );
}
