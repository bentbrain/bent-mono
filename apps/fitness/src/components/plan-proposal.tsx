import { Fragment, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { cva } from "class-variance-authority";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import { cn } from "@bent/ui/utils";
import { appContract } from "@bent/fitness-contracts";
import {
  effectivePrescription,
  formatDate,
  formatShortDate,
  localDate,
  sessionMinutes,
} from "@bent/fitness-contracts/domain";
import type {
  CustomExercise,
  Exercise,
  RecordEntry,
  Settings,
} from "@bent/fitness-contracts/domain";
import {
  proposalCustomExercises,
  proposalAdditions,
  proposalRunSchedule,
  proposalPageVersion,
  proposedPrescription,
} from "@bent/fitness-contracts/proposal";
import type {
  ProposalRunSchedule,
  ProposalWeekBlock,
  ProposalWeekRun,
  ProposalWeeklyRunItem,
  StoredPlan,
} from "@bent/fitness-contracts/proposal";
import { decidePlanProposal, planProposal } from "../server/proposals";
import { useAccount } from "./account-context";
import { ExerciseThumb, prescriptionText, writtenLabel } from "./exercises";
import {
  formatRunDuration,
  formatRunSummaryStats,
  runEffortZones,
  weekdays,
} from "@bent/fitness-contracts/running";
import type {
  RunEffortZone,
  RunTimeline,
  StructuredRun,
} from "@bent/fitness-contracts/running";
import { RunTimelineBar, RunZoneLegend, runZoneFill } from "./run-plan";
import { Icon } from "./icons";
import { Disclosure } from "@bent/ui/sdk/disclosure";
import { Alert, AlertDescription } from "./ui/alert";
import { Card, CardTitle, cardVariants } from "./ui/card";
import { Empty, EmptyDescription } from "./ui/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
} from "./ui/item";
import { Page, PageHeader, PageTitle, backLinkClass } from "./ui/page";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "./ui/section";

type Review = Awaited<ReturnType<typeof planProposal>>;
const dayTypes = { strength: "Strength", run: "Run", rest: "Rest" } as const;

/** Loads the pending proposal; `null` until it has loaded. */
function usePendingProposal() {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    let active = true;
    planProposal({
      data: { contract: appContract, proposalVersion: proposalPageVersion },
    })
      .then((value) => {
        if (active) setReview(value);
      })
      .catch(() => {
        if (active)
          setError("Plan proposals could not load. Reload to try again.");
      });
    return () => {
      active = false;
    };
  }, [loads]);
  return { review, error, reload: () => setLoads((count) => count + 1) };
}

/**
 * Exercises as the plan records them, with names and modes from the
 * catalogue or the written exercises in `library`.
 */
function routineExercises(
  routine: NonNullable<StoredPlan["routines"]>[number],
  library: ReadonlyMap<string, CustomExercise>,
) {
  return routine.exercises.flatMap((proposed): Exercise[] => {
    const exercise = proposedPrescription(proposed, library);
    return exercise ? [exercise] : [];
  });
}

const shortWeekdays = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
] as const;

function addedSessionNote(labels: readonly string[]) {
  return labels.length
    ? `Alongside ${labels.join(", ")}`
    : "Adds a session on this date";
}

function proposedRunNote(item: ProposalWeekRun) {
  if (item.source === "existing")
    return item.oneOff
      ? "Already planned for this date"
      : "Already in your repeating week";
  if (item.alongsideLabels) return addedSessionNote(item.alongsideLabels);
  if (item.replacesLabel) return `Replaces ${item.replacesLabel} on this date`;
  return item.source === "weekly"
    ? `Repeating every ${item.weekday}`
    : undefined;
}

function formatWeekTotal(week: ProposalWeekBlock) {
  if (week.totalDistanceMetres !== undefined) {
    const prefix = week.distanceEstimated ? "~" : "";
    if (week.totalDistanceMetres < 1000) {
      return `${prefix}${Math.max(1, Math.round(week.totalDistanceMetres))} m`;
    }
    const km = week.distanceEstimated
      ? Number((week.totalDistanceMetres / 1000).toFixed(1))
      : week.totalDistanceMetres / 1000;
    return `${prefix}${km} km`;
  }
  if (week.totalSeconds !== undefined) {
    const approx = Boolean(week.secondsEstimated);
    return `${approx ? "~" : ""}${formatRunDuration(week.totalSeconds, approx)}`;
  }
  const count = week.runs.length + week.openRuns.length;
  return `${count} ${count === 1 ? "run" : "runs"}`;
}

function weeklyRunDiffNote(item: ProposalWeeklyRunItem) {
  if (item.status === "removed") {
    return item.previous
      ? `Removes structured steps (was ${item.previous.name})`
      : "Removes structured steps";
  }
  if (item.status === "updated" && item.previous) {
    return `Replaces ${item.previous.name}`;
  }
  if (item.status === "added") {
    return "New repeating run";
  }
  return undefined;
}

function collectZones(schedule: ProposalRunSchedule): RunEffortZone[] {
  const present = new Set<RunEffortZone>();
  for (const week of schedule.weeks) {
    for (const run of week.runs) {
      for (const zone of run.timeline.zones) present.add(zone);
    }
  }
  for (const item of schedule.weekly) {
    if (item.timeline) {
      for (const zone of item.timeline.zones) present.add(zone);
    }
  }
  return runEffortZones.filter((zone) => present.has(zone));
}

/** Where a run in the review comes from, which sets its colour. */
type RunTone = "dated" | "weekly" | "existing" | "removed";

const whenTone: Record<RunTone, string> = {
  dated: "text-emphasis",
  weekly: "text-done-soft-foreground",
  existing: "text-muted-foreground",
  removed: "text-missed-soft-foreground",
};

/** A card of run rows, with a line between rows. */
function RunsCard({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card
      data-slot="proposal-runs-card"
      className={cn("min-w-0 gap-0 p-0", className)}
    >
      {children}
    </Card>
  );
}

/** A run's day and name, with its notes, for a run without a timeline. */
function RunRowHead({
  when,
  tone,
  title,
  stats,
}: {
  when: string;
  tone: RunTone;
  title: string;
  stats?: string;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <div className="flex max-w-full min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span
          className={cn("font-mono text-meta font-semibold", whenTone[tone])}
        >
          {when}
        </span>
        <h3 className="m-0 min-w-0 text-[0.9375rem] font-semibold wrap-anywhere">
          {title}
        </h3>
      </div>
      {stats && (
        <span className="font-mono text-meta text-muted-foreground">
          {stats}
        </span>
      )}
    </div>
  );
}

const runRowClass =
  "grid min-w-0 gap-2 border-b border-border px-4 py-3.5 last:border-b-0";
const runNoteClass = "m-0 text-meta wrap-anywhere text-muted-foreground";

function ProposalRunRow({
  when,
  whenTone: tone = "dated",
  run,
  timeline,
  note,
}: {
  when: string;
  whenTone?: Exclude<RunTone, "removed">;
  run: StructuredRun;
  timeline: RunTimeline;
  note?: string;
}) {
  const stats = formatRunSummaryStats(timeline);
  return (
    <div data-slot="proposal-run-row" className={runRowClass}>
      <RunRowHead
        when={when}
        tone={tone}
        title={run.name}
        stats={`${stats ? `${stats} · ` : ""}${run.steps.length} ${run.steps.length === 1 ? "step" : "steps"}`}
      />
      <RunTimelineBar timeline={timeline} showFormula />
      {note && <p className={runNoteClass}>{note}</p>}
    </div>
  );
}

/**
 * A run row without steps: a weekly run the proposal removes, a day it turns
 * into something else, or a run day with no set length.
 */
function PlainRunRow({
  when,
  tone = "removed",
  title,
  note,
}: {
  when: string;
  tone?: RunTone;
  title: string;
  note?: string;
}) {
  return (
    <div data-slot="proposal-run-row" className={runRowClass}>
      <RunRowHead when={when} tone={tone} title={title} />
      {note && <p className={runNoteClass}>{note}</p>}
    </div>
  );
}

/**
 * A week's runs, with and without set steps, in date order. The bars and the
 * rows both read this order.
 */
function weekRunEntries(week: ProposalWeekBlock) {
  return [...week.runs, ...week.openRuns].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
}

/** One of a week's runs: its steps, or a plain row when it has none. */
function WeekRunRow({
  item,
}: {
  item: ReturnType<typeof weekRunEntries>[number];
}) {
  return "run" in item ? (
    <ProposalRunRow
      when={formatDate(item.date)}
      whenTone={item.source}
      run={item.run}
      timeline={item.timeline}
      note={proposedRunNote(item)}
    />
  ) : (
    <PlainRunRow
      when={formatDate(item.date)}
      tone={item.oneOff ? "existing" : "weekly"}
      title={item.title}
      note={
        item.oneOff
          ? "Planned for this date · no set length"
          : `Repeating every ${item.weekday} · no set length`
      }
    />
  );
}

function WeeklyRunsList({
  items,
  hasDatedBlock,
}: {
  items: ProposalWeeklyRunItem[];
  hasDatedBlock: boolean;
}) {
  if (!items.length) return null;
  return (
    <RunsCard>
      {items.map((item) => {
        const diffNote = weeklyRunDiffNote(item);
        if (item.status === "removed" || !item.run || !item.timeline) {
          return (
            <PlainRunRow
              key={`removed-${item.weekday}`}
              when={`Every ${item.weekday}`}
              title={item.resultingTitle}
              note={diffNote}
            />
          );
        }
        const showFromDate =
          Boolean(item.firstEffectiveDate) &&
          (item.delayedByOverrides || (hasDatedBlock && item.startsAfterBlock));
        const effectiveNote =
          hasDatedBlock && !item.startsAfterBlock && item.firstEffectiveDate
            ? `From ${formatDate(item.firstEffectiveDate)} · skips dates with overrides`
            : item.delayedByOverrides && item.firstEffectiveDate
              ? `First runs ${formatDate(item.firstEffectiveDate)} (after existing overrides)`
              : undefined;
        const when =
          showFromDate && item.firstEffectiveDate
            ? `Every ${item.weekday} · from ${formatShortDate(item.firstEffectiveDate)}`
            : `Every ${item.weekday}`;
        const combinedNote = [
          !item.startsAfterBlock ? effectiveNote : undefined,
          diffNote,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <ProposalRunRow
            key={`weekly-${item.weekday}`}
            when={when}
            whenTone="weekly"
            run={item.run}
            timeline={item.timeline}
            note={combinedNote || undefined}
          />
        );
      })}
    </RunsCard>
  );
}

/** A section's heading row, with an optional numbered phase badge. */
function PhaseHead({
  phase,
  title,
  description,
  children,
}: {
  phase?: { number: number; muted?: boolean };
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <SectionHeader className="items-start">
      <div className="flex min-w-0 items-start gap-2.5">
        {phase && (
          <span
            className={cn(
              "mt-0.5 inline-grid size-7 flex-none place-items-center rounded-full text-xs font-bold",
              phase.muted
                ? "border border-border-strong bg-muted text-secondary-foreground"
                : "bg-ink text-volt dark:bg-volt dark:text-volt-foreground",
            )}
          >
            {phase.number}
          </span>
        )}
        <div className="grid min-w-0 gap-0.5">
          <SectionTitle>{title}</SectionTitle>
          {description && (
            <p className="m-0 text-meta text-muted-foreground">{description}</p>
          )}
        </div>
      </div>
      {children}
    </SectionHeader>
  );
}

function ProposalRuns({ schedule }: { schedule: ProposalRunSchedule }) {
  const [view, setView] = useState<"weeks" | "calendar">("weeks");
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window === "undefined"
      ? true
      : window.matchMedia("(min-width: 720px)").matches,
  );
  const [selectedWeekIndex, setSelectedWeekIndex] = useState(0);
  const [expandAll, setExpandAll] = useState(false);
  const [inspectedKey, setInspectedKey] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia("(min-width: 720px)");
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const activeView = isDesktop ? view : "weeks";

  const zones = useMemo(() => collectZones(schedule), [schedule]);
  const safeWeekIndex = Math.min(
    selectedWeekIndex,
    Math.max(0, schedule.weeks.length - 1),
  );
  const activeWeek = schedule.weeks[safeWeekIndex];
  const hasAddedRuns = schedule.weeks.some((week) =>
    week.runs.some((item) => item.alongsideLabels !== undefined),
  );
  // Runs the plan already has beside a day's session stay alongside it.
  const keptBeside = schedule.weeks.some(
    (week) =>
      week.runs.some((item) => item.additional) ||
      week.openRuns.some((item) => item.additional),
  )
    ? ", and runs added beside a session stay alongside it."
    : " so nothing doubles up.";

  const calendarItems = useMemo(() => {
    const map = new Map<
      string,
      {
        when: string;
        whenTone: RunTone;
        title: string;
        run?: StructuredRun;
        timeline?: RunTimeline;
        note?: string;
      }
    >();
    for (const week of schedule.weeks) {
      for (const item of week.runs) {
        map.set(item.key, {
          when: `Week ${week.weekNumber} · ${formatDate(item.date)}`,
          whenTone: item.source,
          title: item.run.name,
          run: item.run,
          timeline: item.timeline,
          note: proposedRunNote(item),
        });
      }
    }
    for (const item of schedule.weekly) {
      if (item.run && item.timeline) {
        map.set(`w:${item.weekday}`, {
          when:
            (item.startsAfterBlock || item.delayedByOverrides) &&
            item.firstEffectiveDate
              ? `Every ${item.weekday} · from ${formatDate(item.firstEffectiveDate)}`
              : `Every ${item.weekday}`,
          whenTone: "weekly",
          title: item.run.name,
          run: item.run,
          timeline: item.timeline,
          note: weeklyRunDiffNote(item),
        });
      } else if (item.status === "removed") {
        map.set(`w:${item.weekday}`, {
          when: `Every ${item.weekday}`,
          whenTone: "removed",
          title: item.resultingTitle,
          note: weeklyRunDiffNote(item),
        });
      }
    }
    return map;
  }, [schedule]);
  const removedWeekly = useMemo(
    () => schedule.weekly.filter((item) => item.status === "removed"),
    [schedule.weekly],
  );
  const removedByWeekday = useMemo(
    () => new Map(removedWeekly.map((item) => [item.weekday, item])),
    [removedWeekly],
  );

  const firstKey = calendarItems.keys().next().value ?? null;
  const currentInspectKey =
    inspectedKey && calendarItems.has(inspectedKey) ? inspectedKey : firstKey;
  const inspected = currentInspectKey
    ? calendarItems.get(currentInspectKey)
    : undefined;

  if (schedule.mode === "none") return null;

  const legend = zones.length > 1 && <RunZoneLegend zones={zones} />;

  if (schedule.mode === "weekly-only") {
    return (
      <Section data-slot="proposal-runs">
        <PhaseHead title="Repeating weekly runs">{legend}</PhaseHead>
        <WeeklyRunsList items={schedule.weekly} hasDatedBlock={false} />
      </Section>
    );
  }

  if (schedule.mode === "dated-compact") {
    const runs = schedule.weeks.flatMap(weekRunEntries);
    return (
      <Section data-slot="proposal-runs">
        <PhaseHead title="Scheduled runs">{legend}</PhaseHead>
        <RunsCard>
          {runs.map((item) => (
            <WeekRunRow key={item.key} item={item} />
          ))}
        </RunsCard>
      </Section>
    );
  }

  if (schedule.mode === "weekly-with-overrides") {
    const datedRuns = schedule.weeks.flatMap((week) =>
      week.runs.filter((item) => item.source === "dated"),
    );
    return (
      <Section data-slot="proposal-runs">
        <PhaseHead title="Repeating weekly runs">{legend}</PhaseHead>
        <WeeklyRunsList items={schedule.weekly} hasDatedBlock={false} />
        <PhaseHead
          title={hasAddedRuns ? "Scheduled runs" : "Date-specific overrides"}
          description={
            hasAddedRuns
              ? undefined
              : "Replaces the repeating week on these dates."
          }
        />
        <RunsCard>
          {datedRuns.map((item) => (
            <ProposalRunRow
              key={item.key}
              when={formatDate(item.date)}
              whenTone="dated"
              run={item.run}
              timeline={item.timeline}
              note={proposedRunNote(item)}
            />
          ))}
        </RunsCard>
      </Section>
    );
  }

  // Full multi-week block ("dated-block"), optionally followed by ongoing weekly runs.
  const hasWeekly = schedule.weekly.length > 0;
  const shownWeeks = expandAll
    ? schedule.weeks
    : activeWeek
      ? [activeWeek]
      : [];

  return (
    <Section data-slot="proposal-runs">
      <PhaseHead
        phase={hasWeekly ? { number: 1 } : undefined}
        title={
          schedule.datedRange
            ? `${schedule.datedRange.weekSpan}-week run block · ${formatShortDate(schedule.datedRange.start)} – ${formatShortDate(schedule.datedRange.end)}`
            : "Scheduled run block"
        }
        description={
          schedule.datedRange && (
            <>
              {schedule.datedRange.count} dated{" "}
              {schedule.datedRange.count === 1 ? "run" : "runs"} · hover or tap
              any bar chunk for pace and timing
            </>
          )
        }
      >
        <div
          className="inline-flex gap-0.5 rounded-full border border-border bg-muted p-0.75 max-[719px]:hidden"
          role="group"
          aria-label="Run schedule view"
        >
          {(["weeks", "calendar"] as const).map((option) => (
            <Button
              key={option}
              type="button"
              className="min-h-8 rounded-full px-3 py-1.5 text-meta font-semibold text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:shadow-card"
              aria-pressed={activeView === option}
              onClick={() => setView(option)}
            >
              {option === "weeks" ? "Weeks" : "Calendar"}
            </Button>
          ))}
        </div>
      </PhaseHead>

      {legend}

      {activeView === "weeks" ? (
        <>
          <div className="grid gap-1.5">
            <div
              className="grid auto-cols-[minmax(4rem,1fr)] grid-flow-col gap-1.5 overflow-x-auto rounded-lg border border-border bg-card p-2 shadow-card"
              role="group"
              aria-label="Weeks in this run block"
            >
              {schedule.weeks.map((week, idx) => {
                const isSelected = !expandAll && idx === safeWeekIndex;
                return (
                  <Button
                    key={week.monday}
                    type="button"
                    className="group grid justify-items-center gap-1 rounded-md border border-transparent px-1 py-1.5 text-foreground transition-colors hover:bg-muted aria-pressed:border-ink aria-pressed:bg-volt aria-pressed:text-volt-foreground dark:aria-pressed:border-volt"
                    aria-pressed={isSelected}
                    onClick={() => {
                      setExpandAll(false);
                      setSelectedWeekIndex(idx);
                    }}
                  >
                    <span
                      className="flex h-7.5 items-end justify-center gap-0.75"
                      aria-hidden="true"
                    >
                      {weekRunEntries(week).map((item) => {
                        // Every bar uses the schedule's one measure; a run
                        // with no set length gets a short neutral bar.
                        if (!("run" in item))
                          return (
                            <i
                              key={item.key}
                              className="block h-1.5 w-2.25 rounded-t-[3px] rounded-b-[1px] bg-border-strong"
                            />
                          );
                        const height =
                          item.barValue === undefined
                            ? 6
                            : Math.max(
                                8,
                                Math.round(
                                  (item.barValue / schedule.barMax) * 28,
                                ),
                              );
                        return (
                          <i
                            key={item.key}
                            className={cn(
                              "block w-2.25 rounded-t-[3px] rounded-b-[1px]",
                              item.barValue === undefined
                                ? "bg-border-strong"
                                : runZoneFill[item.timeline.peakZone],
                            )}
                            // eslint-disable-next-line fitness/no-inline-style -- A bar's height is its run's size, known only at runtime.
                            style={{ height: `${height}px` }}
                          />
                        );
                      })}
                    </span>
                    <span className="text-xs font-bold text-secondary-foreground group-aria-pressed:text-volt-foreground">
                      W{week.weekNumber}
                    </span>
                    <span className="font-mono text-[0.6875rem] whitespace-nowrap text-muted-foreground group-aria-pressed:text-volt-foreground">
                      {formatWeekTotal(week)}
                    </span>
                  </Button>
                );
              })}
            </div>
            {schedule.weeks.length > 1 && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  appearance="ghost"
                  size="sm"
                  onClick={() => setExpandAll((value) => !value)}
                >
                  {expandAll
                    ? "Show one week at a time"
                    : `Show all ${schedule.weeks.length} weeks`}
                </Button>
              </div>
            )}
          </div>

          <div data-slot="proposal-week-stack" className="grid min-w-0 gap-3">
            {shownWeeks.map((week) => (
              <Fragment key={week.monday}>
                {expandAll && week.gapWeeksBefore > 0 && (
                  <p className="m-0 border-y border-dashed border-border-strong px-3 py-1.5 text-center text-meta text-muted-foreground">
                    {week.gapWeeksBefore} repeating{" "}
                    {week.gapWeeksBefore === 1 ? "week" : "weeks"} between dated
                    blocks
                  </p>
                )}
                <RunsCard>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1.5 rounded-t-lg border-b border-border bg-muted px-4 py-2.5 text-sm">
                    <strong>Week {week.weekNumber}</strong>
                    <span className="text-meta text-muted-foreground">
                      {formatShortDate(week.monday)} –{" "}
                      {formatShortDate(week.sunday)} · {formatWeekTotal(week)}
                    </span>
                  </div>
                  {weekRunEntries(week).map((item) => (
                    <WeekRunRow key={item.key} item={item} />
                  ))}
                </RunsCard>
              </Fragment>
            ))}
          </div>
        </>
      ) : (
        <Card className="min-w-0 gap-3 p-3.5">
          <div className="min-w-0 overflow-x-auto">
            <table
              data-slot="proposal-calendar"
              className="w-full border-separate border-spacing-1 text-xs"
            >
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="w-18 p-1 text-left font-bold text-muted-foreground"
                  >
                    Week
                  </th>
                  {shortWeekdays.map((day) => (
                    <th
                      scope="col"
                      key={day}
                      className="p-1 text-center font-bold text-muted-foreground"
                    >
                      {day}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {schedule.weeks.map((week) => (
                  <Fragment key={week.monday}>
                    {week.gapWeeksBefore > 0 && (
                      <tr>
                        <td
                          colSpan={8}
                          className="border-y border-dashed border-border-strong p-1.5 text-center text-muted-foreground"
                        >
                          {week.gapWeeksBefore} repeating{" "}
                          {week.gapWeeksBefore === 1 ? "week" : "weeks"}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <th scope="row" className={calWeekClass}>
                        <strong className="block text-xs">
                          W{week.weekNumber}
                        </strong>
                        <span className={calWeekMetaClass}>
                          {formatWeekTotal(week)}
                        </span>
                      </th>
                      {week.days.map((day) => {
                        const runs = week.runs.filter(
                          (item) => item.date === day.date,
                        );
                        // Runs saved beside the day's session without steps.
                        const easyExtras = week.openRuns.filter(
                          (item) => item.date === day.date && item.additional,
                        );
                        const hasRegularRun = runs.some(
                          (item) => !item.additional,
                        );
                        return (
                          <td key={day.date} className={calCellClass}>
                            {!hasRegularRun && day.type === "strength" && (
                              <span
                                className={calDayVariants({ type: "strength" })}
                              >
                                {day.title}
                              </span>
                            )}
                            {!hasRegularRun && day.type === "run" && (
                              <span className={calDayVariants({ type: "run" })}>
                                {day.title}
                              </span>
                            )}
                            {easyExtras.map((item) => (
                              <span
                                key={item.key}
                                className={calDayVariants({ type: "run" })}
                              >
                                {item.title}
                              </span>
                            ))}
                            {day.type === "rest" &&
                              runs.length === 0 &&
                              easyExtras.length === 0 && (
                                <span
                                  className={calDayVariants({ type: "rest" })}
                                >
                                  Rest
                                </span>
                              )}
                            {runs.map((item) => (
                              <Button
                                key={item.key}
                                type="button"
                                className={calRunVariants({
                                  tone: item.source,
                                })}
                                aria-pressed={currentInspectKey === item.key}
                                onClick={() => setInspectedKey(item.key)}
                              >
                                <span className={calRunNameClass}>
                                  {item.run.name}
                                </span>
                                <RunTimelineBar
                                  timeline={item.timeline}
                                  size="micro"
                                  interactive={false}
                                />
                              </Button>
                            ))}
                          </td>
                        );
                      })}
                    </tr>
                  </Fragment>
                ))}
                {hasWeekly && (
                  <>
                    <tr>
                      <td
                        colSpan={8}
                        className="border-t border-dashed border-border-strong px-1 pt-2.5 pb-1 font-bold text-done-soft-foreground"
                      >
                        {schedule.allWeeklyAfterBlock && schedule.handoffDate
                          ? `Ongoing repeating week (from ${formatDate(schedule.handoffDate)})`
                          : "Ongoing repeating week (skips dates with overrides)"}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className={calWeekClass}>
                        <strong className="block text-xs text-done-soft-foreground">
                          Ongoing
                        </strong>
                        <span className={calWeekMetaClass}>Weekly</span>
                      </th>
                      {schedule.ongoingWeek.map((day) => {
                        const key = `w:${day.weekday}`;
                        const entry = calendarItems.get(key);
                        const removed = removedByWeekday.get(day.weekday);
                        if (day.type === "run" && day.run && entry?.timeline) {
                          return (
                            <td key={day.weekday} className={calCellClass}>
                              <Button
                                type="button"
                                className={calRunVariants({ tone: "weekly" })}
                                aria-pressed={currentInspectKey === key}
                                onClick={() => setInspectedKey(key)}
                              >
                                <span className={calRunNameClass}>
                                  {day.run.name}
                                </span>
                                <RunTimelineBar
                                  timeline={entry.timeline}
                                  size="micro"
                                  interactive={false}
                                />
                              </Button>
                            </td>
                          );
                        }
                        if (removed) {
                          return (
                            <td key={day.weekday} className={calCellClass}>
                              <Button
                                type="button"
                                className={calRunVariants({ tone: "removed" })}
                                aria-pressed={currentInspectKey === key}
                                onClick={() => setInspectedKey(key)}
                              >
                                <span className={calRunNameClass}>
                                  {removed.resultingTitle}
                                </span>
                                <span className="text-[0.625rem] font-semibold text-missed-soft-foreground">
                                  Steps removed
                                </span>
                              </Button>
                            </td>
                          );
                        }
                        if (day.type === "strength") {
                          return (
                            <td key={day.weekday} className={calCellClass}>
                              <span
                                className={calDayVariants({ type: "strength" })}
                              >
                                {day.title}
                              </span>
                            </td>
                          );
                        }
                        if (day.type === "run") {
                          return (
                            <td key={day.weekday} className={calCellClass}>
                              <span className={calDayVariants({ type: "run" })}>
                                {day.title}
                              </span>
                            </td>
                          );
                        }
                        return (
                          <td key={day.weekday} className={calCellClass}>
                            <span className={calDayVariants({ type: "rest" })}>
                              Rest
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>

          {inspected && (
            <div
              data-slot="proposal-calendar-inspector"
              className="min-w-0 rounded-md border border-border bg-muted [&>[data-slot=proposal-run-row]]:px-3.5 [&>[data-slot=proposal-run-row]]:py-3"
            >
              {inspected.run &&
              inspected.timeline &&
              inspected.whenTone !== "removed" ? (
                <ProposalRunRow
                  when={inspected.when}
                  whenTone={inspected.whenTone}
                  run={inspected.run}
                  timeline={inspected.timeline}
                  note={inspected.note}
                />
              ) : (
                <PlainRunRow
                  when={inspected.when}
                  title={inspected.title}
                  note={inspected.note}
                />
              )}
            </div>
          )}

          {removedWeekly.length > 0 && (
            <div className="grid min-w-0 gap-1 rounded-sm border border-missed-border bg-missed-soft px-3 py-2.5 text-meta wrap-anywhere">
              {removedWeekly.map((item) => (
                <p key={item.weekday} className="m-0 min-w-0">
                  <strong className="text-missed-soft-foreground">
                    Every {item.weekday}:
                  </strong>{" "}
                  {weeklyRunDiffNote(item)} → {item.resultingTitle}.
                </p>
              ))}
            </div>
          )}
        </Card>
      )}

      {hasWeekly && activeView === "weeks" && (
        <div className="mt-1.5 grid gap-3">
          <div
            data-slot="proposal-handoff"
            className="min-w-0 rounded-md border border-dashed border-done-border bg-done-soft px-3.5 py-2.5 text-sm wrap-anywhere"
          >
            {schedule.allWeeklyAfterBlock && schedule.handoffDate ? (
              <p className="m-0">
                <strong className="text-done-soft-foreground">
                  {schedule.weeks[schedule.weeks.length - 1]?.sunday &&
                  schedule.handoffDate >
                    schedule.weeks[schedule.weeks.length - 1]!.sunday
                    ? `After Week ${schedule.datedRange?.weekSpan ?? schedule.weeks.length} (from ${formatDate(schedule.handoffDate)}):`
                    : `From ${formatDate(schedule.handoffDate)}:`}
                </strong>{" "}
                {hasAddedRuns
                  ? "Your repeating weekly runs begin."
                  : `your repeating weekly runs take over automatically. Dated runs above replace these on their dates${keptBeside}`}
              </p>
            ) : (
              <p className="m-0">
                <strong className="text-done-soft-foreground">
                  Repeating weekly runs:
                </strong>{" "}
                {hasAddedRuns
                  ? "Check the notes on each dated run to see how it fits."
                  : `dated runs above replace these on their dates${keptBeside}`}
              </p>
            )}
          </div>
          <PhaseHead
            phase={{ number: 2, muted: true }}
            title={
              schedule.allWeeklyAfterBlock
                ? "Ongoing repeating runs"
                : "Repeating weekly runs"
            }
            description={
              schedule.allWeeklyAfterBlock
                ? "Repeats each week once the dated block ends."
                : "Repeats each week. Date overrides take priority."
            }
          />
          <WeeklyRunsList items={schedule.weekly} hasDatedBlock />
        </div>
      )}
    </Section>
  );
}

const calWeekClass =
  "px-1.5 py-1 pl-0.5 text-left align-middle whitespace-nowrap";
const calWeekMetaClass =
  "block font-mono text-[0.6875rem] font-medium text-muted-foreground";
const calCellClass = "min-w-21 align-middle";
const calRunNameClass = "truncate text-[0.6875rem] font-semibold";

/** A planned day without a proposed run in the calendar. */
const calDayVariants = cva(
  "block truncate rounded-sm px-1.5 py-2 text-center text-[0.6875rem] font-semibold",
  {
    variants: {
      type: {
        strength: "bg-muted text-secondary-foreground",
        run: "bg-done-soft text-done-soft-foreground",
        rest: "text-muted-foreground opacity-55",
      },
    },
  },
);

/** A run in the calendar. The one shown below the calendar is outlined in volt. */
const calRunVariants = cva(
  "grid w-full gap-1 rounded-sm border px-1.75 py-1.5 text-left text-foreground transition-colors hover:border-emphasis aria-pressed:border-emphasis aria-pressed:ring-2 aria-pressed:ring-volt",
  {
    variants: {
      tone: {
        dated: "border-border bg-card",
        weekly: "border-dashed border-border-strong bg-card",
        existing: "border-dashed border-border bg-muted",
        removed: "border-dashed border-missed-border bg-missed-soft",
      },
    },
  },
);

function ProposalRunsContainer({
  settings,
  plan,
  today,
  accepted,
  records,
}: {
  settings: Settings;
  plan: StoredPlan;
  today: string;
  accepted?: Settings;
  records: readonly RecordEntry[];
}) {
  const schedule = useMemo(
    () => proposalRunSchedule(settings, plan, today, accepted, records),
    [settings, plan, today, accepted, records],
  );
  return <ProposalRuns schedule={schedule} />;
}

/** A notice on the week screen while a proposal waits for review. */
export function ProposalNotice() {
  const { review } = usePendingProposal();
  if (!review?.proposal) return null;
  return (
    <Card
      tone="ink"
      data-slot="proposal-notice"
      className="flex-row flex-wrap items-center justify-between gap-3 border-l-4 border-l-volt"
    >
      <p className="m-0 flex-[1_1_17.5rem] text-ink-muted">
        <strong className="text-ink-foreground">
          Your assistant proposed a new training plan.
        </strong>{" "}
        Your plan stays the same until you accept it.
      </p>
      <Button appearance="primary" render={<Link to="/proposal" />}>
        Review plan
      </Button>
    </Card>
  );
}

const backLink = (
  <Button className={backLinkClass} render={<Link to="/" />}>
    <Icon name="back" size={16} /> Back to week
  </Button>
);

/** A heading inside a written exercise guide. */
const cardHeadingClass = "m-0 text-card-title";

export function ProposalScreen() {
  const { sync, today, settings } = useAccount();
  const navigate = useNavigate();
  const { review, error: loadError, reload } = usePendingProposal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Set once Fitness confirmed the decision but the new plan didn't load. */
  const [decided, setDecided] = useState(false);
  async function decide(
    request: Parameters<typeof decidePlanProposal>[0]["data"],
  ) {
    setBusy(true);
    setError("");
    try {
      const outcome = await settle(request);
      if (outcome === "done") await navigate({ to: "/" });
    } finally {
      setBusy(false);
    }
  }
  /** Records the decision and loads the new plan. */
  async function settle(
    request: Parameters<typeof decidePlanProposal>[0]["data"],
  ) {
    try {
      const result = await decidePlanProposal({
        data: {
          ...request,
          contract: appContract,
          proposalVersion: proposalPageVersion,
        },
      });
      if (result.error) {
        setError(result.error);
        // The settings changed since the review loaded: show it afresh.
        if (result.stale) reload();
        return "failed";
      }
    } catch {
      setError(
        "Fitness couldn't confirm this change. Reload to see whether your plan changed.",
      );
      return "failed";
    }
    if (request.decision === "accepted" && !(await sync.retry())) {
      setDecided(true);
      setError("Your new plan is saved. Reload to see it.");
      return "failed";
    }
    return "done";
  }
  if (loadError)
    return (
      <Page className="gap-4">
        {backLink}
        <Alert variant="missed" role="alert">
          <AlertDescription>
            <p>{loadError}</p>
          </AlertDescription>
        </Alert>
      </Page>
    );
  if (!review) return <Page className="gap-4">{backLink}</Page>;
  const { proposal, review: check } = review;
  if (!proposal)
    return (
      <Page className="gap-4">
        {backLink}
        <PageHeader>
          <PageTitle>Plan proposal</PageTitle>
        </PageHeader>
        <Empty>
          <EmptyDescription>
            No plan is waiting for review. Ask your assistant to propose one.
          </EmptyDescription>
        </Empty>
      </Page>
    );
  const { plan } = proposal;
  const library = proposalCustomExercises(settings, plan);
  const written = plan.customExercises ?? [];
  const routines = [
    ...(plan.routines ?? []).map((routine) => ({
      routine,
      note: undefined,
      intro: false,
    })),
    ...proposalAdditions(check?.accepted ?? settings, plan).flatMap(
      ({ date, session, alongsideLabels, intro }) =>
        session.type === "strength"
          ? [
              {
                routine: { ...session.routine, id: session.id },
                note: `${formatDate(date)} · ${addedSessionNote(alongsideLabels)}`,
                intro,
              },
            ]
          : [],
    ),
  ];
  const blocked = !check?.ok;
  const unsaved = sync.pending > 0;
  const weeklyLabels = new Set(weekdays.map((day) => `Every ${day}`));
  const changes = (check?.changes ?? []).filter(
    (change) => !weeklyLabels.has(change.label),
  );
  const acceptText =
    plan.routines || plan.schedule
      ? `Accepting applies the changes above and resets future dated overrides for strength, easy runs and rest from ${formatDate(today)}, except on dates with added sessions.`
      : plan.additionalSessions && !plan.weeklyRuns && !plan.datedRuns
        ? "Accepting adds these sessions to your current plan."
        : "Accepting updates your run schedule.";
  return (
    <Page data-feedback-private data-feedback-redact>
      <div className="grid gap-3">
        {backLink}
        <PageHeader>
          <PageTitle
            eyebrow={`Plan proposal · ${formatDate(
              localDate(settings.timezone, new Date(proposal.createdAt)),
            )}`}
            description={plan.goal}
          >
            New training plan
          </PageTitle>
        </PageHeader>
      </div>
      <Card
        tone="ink"
        data-slot="plan-summary"
        className="border-l-4 border-l-volt p-5 sm:p-6"
      >
        <p className="m-0 max-w-prose text-card-title font-medium text-balance">
          {plan.summary}
        </p>
      </Card>
      {plan.schedule && (
        <Section>
          <SectionHeader>
            <SectionTitle>Your week</SectionTitle>
          </SectionHeader>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2 p-0">
            {plan.schedule.map((type, index) => (
              <li key={weekdays[index]} className={weekDayVariants({ type })}>
                <span className="text-meta text-muted-foreground">
                  {weekdays[index]}
                </span>
                <strong>{dayTypes[type]}</strong>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <ProposalRunsContainer
        settings={settings}
        plan={plan}
        today={today}
        accepted={check?.accepted}
        records={sync.records}
      />
      {routines.map(({ routine, note, intro }) => {
        const exercises = routineExercises(routine, library);
        return (
          <Section key={routine.id}>
            <SectionHeader>
              <SectionTitle>{routine.name}</SectionTitle>
              {note && <SectionDescription>{note}</SectionDescription>}
              <SectionDescription>
                About{" "}
                {sessionMinutes(
                  { id: routine.id, name: routine.name, exercises },
                  intro,
                )}{" "}
                min · {exercises.length}{" "}
                {exercises.length === 1 ? "exercise" : "exercises"}
                {intro && " · Introduction · up to 2 sets"}
              </SectionDescription>
            </SectionHeader>
            <ItemGroup>
              {exercises.map((exercise, index) => (
                <Item
                  data-slot="proposal-exercise"
                  key={`${exercise.id}:${index}`}
                >
                  <ItemMedia>
                    <ExerciseThumb id={exercise.id} />
                  </ItemMedia>
                  <ItemContent>
                    <h3 className="m-0 text-body font-semibold wrap-anywhere">
                      {exercise.name}
                    </h3>
                    <ItemDescription>
                      {prescriptionText(effectivePrescription(exercise, intro))}
                    </ItemDescription>
                    {library.has(exercise.id) && (
                      <p className="m-0 mt-1 flex items-center gap-1.5 text-meta font-semibold text-emphasis">
                        {writtenLabel}
                      </p>
                    )}
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          </Section>
        );
      })}
      {written.length > 0 && (
        <Section data-slot="proposal-written">
          <SectionHeader>
            <SectionTitle>{writtenLabel}</SectionTitle>
            <SectionDescription>
              Your assistant wrote the steps for{" "}
              {written.length === 1 ? "this exercise" : "these exercises"}.
              Accepting adds {written.length === 1 ? "it" : "them"} to Exercises
              with the written guide.
            </SectionDescription>
          </SectionHeader>
          {written.map((exercise) => (
            <Disclosure
              className={cn(cardVariants(), "gap-0 py-1 sm:py-1")}
              key={exercise.id}
              summary={exercise.name}
            >
              <div className="grid gap-1.5 pb-3 [&>h3]:mt-2 [&>h3]:text-[0.9375rem]">
                <h3 className={cardHeadingClass}>Set up</h3>
                <p className="m-0 text-secondary-foreground">
                  {exercise.setup}
                </p>
                <h3 className={cardHeadingClass}>Move</h3>
                <ol className="m-0 grid gap-2 pl-5.5 marker:font-bold marker:text-emphasis">
                  {exercise.steps.map((step) => (
                    <li
                      key={step}
                      className="leading-normal text-secondary-foreground"
                    >
                      {step}
                    </li>
                  ))}
                </ol>
                <h3 className={cardHeadingClass}>Watch for</h3>
                <p className="m-0 text-secondary-foreground">
                  {exercise.avoid}
                </p>
              </div>
            </Disclosure>
          ))}
        </Section>
      )}
      {changes.length > 0 && (
        <Card data-slot="proposal-changes" as="section">
          <CardTitle level="h2" className="text-section-title">
            Also changes
          </CardTitle>
          <dl className="m-0 grid gap-3">
            {changes.map((change) => (
              <div
                key={change.label}
                className="grid gap-0.5 border-t border-border pt-3 first:border-t-0 first:pt-0"
              >
                <dt className="text-meta text-muted-foreground">
                  {change.label}
                </dt>
                <dd className="m-0 grid font-semibold">
                  {change.to}
                  <span className="text-meta font-normal text-muted-foreground">
                    Now: {change.from}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
      {check && check.warnings.length > 0 && (
        <Card tone="accent" data-slot="proposal-warnings" as="section">
          <CardTitle level="h2" className="text-section-title">
            Worth checking
          </CardTitle>
          <ul className="m-0 grid gap-1.5 pl-5">
            {check.warnings.map((warning) => (
              <li key={`${warning.path}:${warning.message}`}>
                {warning.message}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {check && !check.ok && (
        <Alert variant="missed" role="alert">
          <AlertDescription>
            <p className="font-semibold">
              This plan no longer fits your account. Ask your assistant for a
              new one.
            </p>
            <ul className="m-0 grid gap-1 pl-5">
              {check.errors.map((problem) => (
                <li key={`${problem.path}:${problem.message}`}>
                  {problem.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <Card data-slot="finish-bar" className="gap-3 shadow-lift">
        <p className="m-0">{acceptText}</p>
        {unsaved && (
          <p className="m-0 text-meta font-semibold text-missed-soft-foreground">
            Finish saving your changes before accepting.
          </p>
        )}
        <div className="flex flex-wrap gap-2 [&>*]:flex-auto sm:[&>*]:flex-none">
          {decided ? (
            <Button
              appearance="primary"
              onClick={() => window.location.reload()}
            >
              Reload
            </Button>
          ) : (
            <>
              <Button
                appearance="primary"
                disabled={busy || blocked || unsaved || !check}
                data-agent-confirm={acceptText}
                onClick={() =>
                  check &&
                  void decide({
                    id: proposal.id,
                    decision: "accepted",
                    reviewedRevision: check.revision,
                  })
                }
              >
                Accept plan
              </Button>
              <Button
                appearance="outline"
                disabled={busy}
                data-agent-confirm="Dismisses this proposed plan"
                onClick={() =>
                  void decide({ id: proposal.id, decision: "dismissed" })
                }
              >
                Dismiss
              </Button>
            </>
          )}
        </div>
        {error && (
          <p
            role="alert"
            className="m-0 text-meta font-semibold text-missed-soft-foreground"
          >
            {error}
          </p>
        )}
      </Card>
    </Page>
  );
}

/** A day of the proposed repeating week, tinted by what it holds. */
const weekDayVariants = cva("grid gap-0.5 rounded-md border px-3 py-2.5", {
  variants: {
    type: {
      strength: "border-accent-border bg-accent text-accent-foreground",
      run: "border-done-border bg-done-soft text-done-soft-foreground",
      rest: "border-dashed border-border-strong bg-card text-muted-foreground",
    },
  },
});
