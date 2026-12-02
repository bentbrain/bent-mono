import { Fragment, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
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
  runZoneLabels,
  weekdays,
} from "@bent/fitness-contracts/running";
import type {
  RunEffortZone,
  RunTimeline,
  StructuredRun,
} from "@bent/fitness-contracts/running";
import { RunTimelineBar } from "./run-plan";
import { Icon } from "./icons";
import { Disclosure } from "@bent/ui/sdk/disclosure";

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
  return `${week.runs.length} ${week.runs.length === 1 ? "run" : "runs"}`;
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

function ProposalRunRow({
  when,
  whenTone = "dated",
  run,
  timeline,
  note,
}: {
  when: string;
  whenTone?: "dated" | "weekly";
  run: StructuredRun;
  timeline: RunTimeline;
  note?: string;
}) {
  const stats = formatRunSummaryStats(timeline);
  return (
    <div className="proposal-run-row">
      <div className="proposal-run-head">
        <div className="proposal-run-title">
          <span className={`proposal-run-when is-${whenTone}`}>{when}</span>
          <h3>{run.name}</h3>
        </div>
        <span className="proposal-run-stats">
          {stats ? `${stats} · ` : ""}
          {run.steps.length} {run.steps.length === 1 ? "step" : "steps"}
        </span>
      </div>
      <RunTimelineBar timeline={timeline} showFormula />
      {note && <p className="proposal-run-note">{note}</p>}
    </div>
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
    <div className="card proposal-runs-card">
      {items.map((item) => {
        const diffNote = weeklyRunDiffNote(item);
        if (item.status === "removed" || !item.run || !item.timeline) {
          return (
            <div
              className="proposal-run-row is-removed"
              key={`removed-${item.weekday}`}
            >
              <div className="proposal-run-head">
                <div className="proposal-run-title">
                  <span className="proposal-run-when is-removed">
                    Every {item.weekday}
                  </span>
                  <h3>{item.resultingTitle}</h3>
                </div>
              </div>
              {diffNote && <p className="proposal-run-note">{diffNote}</p>}
            </div>
          );
        }
        const showFromDate =
          Boolean(item.firstEffectiveDate) &&
          (item.delayedByOverrides || (hasDatedBlock && item.startsAfterBlock));
        const effectiveNote =
          hasDatedBlock && !item.startsAfterBlock && item.firstEffectiveDate
            ? `From ${formatDate(item.firstEffectiveDate)} · fills dates without a dated run`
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
    </div>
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

  const calendarItems = useMemo(() => {
    const map = new Map<
      string,
      {
        when: string;
        whenTone: "dated" | "weekly" | "removed";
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

  const legend = zones.length > 1 && (
    <ul className="run-zone-legend proposal-run-legend" aria-label="Effort key">
      {zones.map((zone) => (
        <li key={zone}>
          <i className={`run-zone-dot is-${zone}`} aria-hidden="true" />
          <span>{runZoneLabels[zone]}</span>
        </li>
      ))}
    </ul>
  );

  if (schedule.mode === "weekly-only") {
    return (
      <section className="proposal-runs">
        <div className="proposal-phase-head">
          <h2 className="section-label">Repeating weekly runs</h2>
          {legend}
        </div>
        <WeeklyRunsList items={schedule.weekly} hasDatedBlock={false} />
      </section>
    );
  }

  if (schedule.mode === "dated-compact") {
    const runs = schedule.weeks.flatMap((week) => week.runs);
    return (
      <section className="proposal-runs">
        <div className="proposal-phase-head">
          <h2 className="section-label">Scheduled runs</h2>
          {legend}
        </div>
        <div className="card proposal-runs-card">
          {runs.map((item) => (
            <ProposalRunRow
              key={item.key}
              when={formatDate(item.date)}
              whenTone="dated"
              run={item.run}
              timeline={item.timeline}
              note={proposedRunNote(item)}
            />
          ))}
        </div>
      </section>
    );
  }

  if (schedule.mode === "weekly-with-overrides") {
    const datedRuns = schedule.weeks.flatMap((week) =>
      week.runs.filter((item) => item.source === "dated"),
    );
    return (
      <section className="proposal-runs">
        <div className="proposal-phase-head">
          <h2 className="section-label">Repeating weekly runs</h2>
          {legend}
        </div>
        <WeeklyRunsList items={schedule.weekly} hasDatedBlock={false} />
        <div className="proposal-phase-head">
          <h2 className="section-label">
            {hasAddedRuns ? "Scheduled runs" : "Date-specific overrides"}
          </h2>
          {!hasAddedRuns && (
            <p className="subtitle">
              Replaces the repeating week on these dates.
            </p>
          )}
        </div>
        <div className="card proposal-runs-card">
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
        </div>
      </section>
    );
  }

  // Full multi-week block ("dated-block"), optionally followed by ongoing weekly runs.
  const hasWeekly = schedule.weekly.length > 0;
  const maxWeekMeasure = Math.max(
    1,
    ...schedule.weeks.flatMap((week) =>
      week.runs.map(
        (item) =>
          item.timeline.distanceMetres ??
          item.timeline.estimatedDistanceMetres ??
          item.timeline.exactSeconds ??
          item.timeline.estimatedSeconds ??
          1,
      ),
    ),
  );
  const shownWeeks = expandAll
    ? schedule.weeks
    : activeWeek
      ? [activeWeek]
      : [];

  return (
    <section className="proposal-runs">
      <div className="proposal-phase-head">
        <div className="proposal-phase-title">
          {hasWeekly && <span className="proposal-phase-num">1</span>}
          <div>
            <h2 className="section-label">
              {schedule.datedRange
                ? `${schedule.datedRange.weekSpan}-week run block · ${formatShortDate(schedule.datedRange.start)} – ${formatShortDate(schedule.datedRange.end)}`
                : "Scheduled run block"}
            </h2>
            {schedule.datedRange && (
              <p className="subtitle">
                {schedule.datedRange.count} dated{" "}
                {schedule.datedRange.count === 1 ? "run" : "runs"} · hover or
                tap any bar chunk for pace and timing
              </p>
            )}
          </div>
        </div>
        <div
          className="proposal-view-toggle"
          role="group"
          aria-label="Run schedule view"
        >
          <Button
            type="button"
            aria-pressed={activeView === "weeks"}
            onClick={() => setView("weeks")}
          >
            Weeks
          </Button>
          <Button
            type="button"
            aria-pressed={activeView === "calendar"}
            onClick={() => setView("calendar")}
          >
            Calendar
          </Button>
        </div>
      </div>

      {legend}

      {activeView === "weeks" ? (
        <>
          <div className="proposal-arc-bar">
            <div
              className="proposal-arc"
              role="group"
              aria-label="Weeks in this run block"
            >
              {schedule.weeks.map((week, idx) => {
                const isSelected = !expandAll && idx === safeWeekIndex;
                return (
                  <Button
                    key={week.monday}
                    type="button"
                    className={`proposal-arc-col${isSelected ? " is-active" : ""}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setExpandAll(false);
                      setSelectedWeekIndex(idx);
                    }}
                  >
                    <span className="proposal-arc-bars" aria-hidden="true">
                      {week.runs.map((item) => {
                        const measure =
                          item.timeline.distanceMetres ??
                          item.timeline.estimatedDistanceMetres ??
                          item.timeline.exactSeconds ??
                          item.timeline.estimatedSeconds ??
                          maxWeekMeasure * 0.6;
                        const height = Math.max(
                          8,
                          Math.round((measure / maxWeekMeasure) * 28),
                        );
                        return (
                          <i
                            key={item.key}
                            className={`proposal-arc-pip is-${item.timeline.peakZone}`}
                            style={{ height: `${height}px` }}
                          />
                        );
                      })}
                    </span>
                    <span className="proposal-arc-wk">W{week.weekNumber}</span>
                    <span className="proposal-arc-total">
                      {formatWeekTotal(week)}
                    </span>
                  </Button>
                );
              })}
            </div>
            {schedule.weeks.length > 1 && (
              <div className="proposal-arc-foot">
                <Button
                  type="button"
                  appearance="ghost"
                  onClick={() => setExpandAll((value) => !value)}
                >
                  {expandAll
                    ? "Show one week at a time"
                    : `Show all ${schedule.weeks.length} weeks`}
                </Button>
              </div>
            )}
          </div>

          <div className="proposal-week-stack">
            {shownWeeks.map((week) => (
              <Fragment key={week.monday}>
                {expandAll && week.gapWeeksBefore > 0 && (
                  <p className="proposal-gap-note">
                    {week.gapWeeksBefore} repeating{" "}
                    {week.gapWeeksBefore === 1 ? "week" : "weeks"} between dated
                    blocks
                  </p>
                )}
                <div className="card proposal-runs-card">
                  <div className="proposal-week-card-head">
                    <strong>Week {week.weekNumber}</strong>
                    <span>
                      {formatShortDate(week.monday)} –{" "}
                      {formatShortDate(week.sunday)} · {formatWeekTotal(week)}
                    </span>
                  </div>
                  {week.runs.map((item) => (
                    <ProposalRunRow
                      key={item.key}
                      when={formatDate(item.date)}
                      whenTone={item.source}
                      run={item.run}
                      timeline={item.timeline}
                      note={proposedRunNote(item)}
                    />
                  ))}
                </div>
              </Fragment>
            ))}
          </div>
        </>
      ) : (
        <div className="card proposal-calendar-card">
          <div className="proposal-calendar-scroll">
            <table className="proposal-calendar">
              <thead>
                <tr>
                  <th scope="col" className="is-week-col">
                    Week
                  </th>
                  {shortWeekdays.map((day) => (
                    <th scope="col" key={day}>
                      {day}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {schedule.weeks.map((week) => (
                  <Fragment key={week.monday}>
                    {week.gapWeeksBefore > 0 && (
                      <tr className="proposal-calendar-gap">
                        <td colSpan={8}>
                          {week.gapWeeksBefore} repeating{" "}
                          {week.gapWeeksBefore === 1 ? "week" : "weeks"}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <th scope="row" className="proposal-cal-wk">
                        <strong>W{week.weekNumber}</strong>
                        <span>{formatWeekTotal(week)}</span>
                      </th>
                      {week.days.map((day) => {
                        const runs = week.runs.filter(
                          (item) => item.date === day.date,
                        );
                        const hasRegularRun = runs.some(
                          (item) => !item.alongsideLabels,
                        );
                        return (
                          <td key={day.date} className="proposal-cal-cell">
                            {!hasRegularRun && day.type === "strength" && (
                              <span className="proposal-cal-strength">
                                {day.title}
                              </span>
                            )}
                            {!hasRegularRun && day.type === "run" && (
                              <span className="proposal-cal-easy">
                                {day.title}
                              </span>
                            )}
                            {day.type === "rest" && runs.length === 0 && (
                              <span className="proposal-cal-rest">Rest</span>
                            )}
                            {runs.map((item) => {
                              const isSelected = currentInspectKey === item.key;
                              return (
                                <Button
                                  key={item.key}
                                  type="button"
                                  className={`proposal-cal-run is-${item.source}${isSelected ? " is-selected" : ""}`}
                                  aria-pressed={isSelected}
                                  onClick={() => setInspectedKey(item.key)}
                                >
                                  <span className="proposal-cal-run-name">
                                    {item.run.name}
                                  </span>
                                  <RunTimelineBar
                                    timeline={item.timeline}
                                    size="micro"
                                    interactive={false}
                                  />
                                </Button>
                              );
                            })}
                          </td>
                        );
                      })}
                    </tr>
                  </Fragment>
                ))}
                {hasWeekly && (
                  <>
                    <tr className="proposal-calendar-handoff">
                      <td colSpan={8}>
                        {schedule.allWeeklyAfterBlock && schedule.handoffDate
                          ? `Ongoing repeating week (from ${formatDate(schedule.handoffDate)})`
                          : hasAddedRuns
                            ? "Ongoing repeating week"
                            : "Ongoing repeating week (fills dates without a dated run)"}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className="proposal-cal-wk is-ongoing">
                        <strong>Ongoing</strong>
                        <span>Weekly</span>
                      </th>
                      {schedule.ongoingWeek.map((day) => {
                        const key = `w:${day.weekday}`;
                        const entry = calendarItems.get(key);
                        const removed = removedByWeekday.get(day.weekday);
                        if (day.type === "run" && day.run && entry?.timeline) {
                          const isSelected = currentInspectKey === key;
                          return (
                            <td key={day.weekday} className="proposal-cal-cell">
                              <Button
                                type="button"
                                className={`proposal-cal-run is-weekly${isSelected ? " is-selected" : ""}`}
                                aria-pressed={isSelected}
                                onClick={() => setInspectedKey(key)}
                              >
                                <span className="proposal-cal-run-name">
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
                          const isSelected = currentInspectKey === key;
                          return (
                            <td key={day.weekday} className="proposal-cal-cell">
                              <Button
                                type="button"
                                className={`proposal-cal-run is-removed${isSelected ? " is-selected" : ""}`}
                                aria-pressed={isSelected}
                                onClick={() => setInspectedKey(key)}
                              >
                                <span className="proposal-cal-run-name">
                                  {removed.resultingTitle}
                                </span>
                                <span className="proposal-cal-removed-tag">
                                  Steps removed
                                </span>
                              </Button>
                            </td>
                          );
                        }
                        if (day.type === "strength") {
                          return (
                            <td key={day.weekday} className="proposal-cal-cell">
                              <span className="proposal-cal-strength">
                                {day.title}
                              </span>
                            </td>
                          );
                        }
                        if (day.type === "run") {
                          return (
                            <td key={day.weekday} className="proposal-cal-cell">
                              <span className="proposal-cal-easy">
                                {day.title}
                              </span>
                            </td>
                          );
                        }
                        return (
                          <td key={day.weekday} className="proposal-cal-cell">
                            <span className="proposal-cal-rest">Rest</span>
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
            <div className="proposal-calendar-inspector">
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
                <div className="proposal-run-row is-removed">
                  <div className="proposal-run-head">
                    <div className="proposal-run-title">
                      <span className="proposal-run-when is-removed">
                        {inspected.when}
                      </span>
                      <h3>{inspected.title}</h3>
                    </div>
                  </div>
                  {inspected.note && (
                    <p className="proposal-run-note">{inspected.note}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {removedWeekly.length > 0 && (
            <div className="proposal-cal-removed-summary">
              {removedWeekly.map((item) => (
                <p key={item.weekday}>
                  <strong>Every {item.weekday}:</strong>{" "}
                  {weeklyRunDiffNote(item)} → {item.resultingTitle}.
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {hasWeekly && activeView === "weeks" && (
        <div className="proposal-ongoing-section">
          {schedule.allWeeklyAfterBlock && schedule.handoffDate ? (
            <div className="proposal-handoff">
              <p>
                <strong>
                  {schedule.weeks[schedule.weeks.length - 1]?.sunday &&
                  schedule.handoffDate >
                    schedule.weeks[schedule.weeks.length - 1]!.sunday
                    ? `After Week ${schedule.datedRange?.weekSpan ?? schedule.weeks.length} (from ${formatDate(schedule.handoffDate)}):`
                    : `From ${formatDate(schedule.handoffDate)}:`}
                </strong>{" "}
                {hasAddedRuns
                  ? "Your repeating weekly runs begin."
                  : "your repeating weekly runs take over automatically. Dated runs above replace these on their dates so nothing doubles up."}
              </p>
            </div>
          ) : (
            <div className="proposal-handoff">
              <p>
                <strong>Repeating weekly runs:</strong>{" "}
                {hasAddedRuns
                  ? "Check the notes on each dated run to see how it fits."
                  : "dated runs above replace these on their dates so nothing doubles up."}
              </p>
            </div>
          )}
          <div className="proposal-phase-head">
            <div className="proposal-phase-title">
              <span className="proposal-phase-num is-muted">2</span>
              <div>
                <h2 className="section-label">
                  {schedule.allWeeklyAfterBlock
                    ? "Ongoing repeating runs"
                    : "Repeating weekly runs"}
                </h2>
                <p className="subtitle">
                  {schedule.allWeeklyAfterBlock
                    ? "Repeats each week once the dated block ends."
                    : "Repeats on any matching weekday without a dated run."}
                </p>
              </div>
            </div>
          </div>
          <WeeklyRunsList items={schedule.weekly} hasDatedBlock />
        </div>
      )}
    </section>
  );
}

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
    <div className="proposal-notice card">
      <p>
        <strong>Your assistant proposed a new training plan.</strong> Your plan
        stays the same until you accept it.
      </p>
      <Button appearance="outline" render={<Link to="/proposal" />}>
        Review plan
      </Button>
    </div>
  );
}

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
  const head = (
    <Button className="back-link" render={<Link to="/" />}>
      <Icon name="back" size={16} /> Back to week
    </Button>
  );
  if (loadError)
    return (
      <section className="proposal-screen">
        {head}
        <p role="alert">{loadError}</p>
      </section>
    );
  if (!review) return <section className="proposal-screen">{head}</section>;
  const { proposal, review: check } = review;
  if (!proposal)
    return (
      <section className="proposal-screen">
        {head}
        <header className="page-head">
          <h1>Plan proposal</h1>
        </header>
        <p className="empty">
          No plan is waiting for review. Ask your assistant to propose one.
        </p>
      </section>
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
      ? `Accepting applies the changes above and resets future dated overrides for strength, easy runs and rest from ${formatDate(today)}.`
      : plan.additionalSessions && !plan.weeklyRuns && !plan.datedRuns
        ? "Accepting adds these sessions to your current plan."
        : "Accepting updates your run schedule.";
  return (
    <section
      className="proposal-screen"
      data-feedback-private
      data-feedback-redact
    >
      {head}
      <header className="page-head">
        <p className="eyebrow">
          Plan proposal ·{" "}
          {formatDate(
            localDate(settings.timezone, new Date(proposal.createdAt)),
          )}
        </p>
        <h1>New training plan</h1>
        {plan.goal && <p className="subtitle">{plan.goal}</p>}
      </header>
      <div className="plan-summary input-notice">
        <p>{plan.summary}</p>
      </div>
      {plan.schedule && (
        <>
          <h2 className="section-label">Your week</h2>
          <ul className="proposal-week">
            {plan.schedule.map((type, index) => (
              <li key={weekdays[index]}>
                <span>{weekdays[index]}</span>
                <strong>{dayTypes[type]}</strong>
              </li>
            ))}
          </ul>
        </>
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
          <section className="proposal-routine" key={routine.id}>
            <h2 className="section-label">{routine.name}</h2>
            {note && <p className="subtitle">{note}</p>}
            <p className="subtitle">
              About{" "}
              {sessionMinutes(
                { id: routine.id, name: routine.name, exercises },
                intro,
              )}{" "}
              min · {exercises.length}{" "}
              {exercises.length === 1 ? "exercise" : "exercises"}
              {intro && " · Introduction · up to 2 sets"}
            </p>
            <div className="plan-list">
              {exercises.map((exercise, index) => (
                <article
                  className="proposal-exercise"
                  key={`${exercise.id}:${index}`}
                >
                  <ExerciseThumb id={exercise.id} />
                  <div>
                    <h3>{exercise.name}</h3>
                    <p className="prescription">
                      {prescriptionText(effectivePrescription(exercise, intro))}
                    </p>
                    {library.has(exercise.id) && (
                      <p className="written-by">{writtenLabel}</p>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>
        );
      })}
      {written.length > 0 && (
        <section className="proposal-written">
          <h2 className="section-label">{writtenLabel}</h2>
          <p className="subtitle">
            Your assistant wrote the steps for{" "}
            {written.length === 1 ? "this exercise" : "these exercises"}.
            Accepting adds {written.length === 1 ? "it" : "them"} to Exercises
            with the written guide.
          </p>
          {written.map((exercise) => (
            <Disclosure
              className="proposal-guide card"
              key={exercise.id}
              summary={exercise.name}
            >
              <h3>Set up</h3>
              <p>{exercise.setup}</p>
              <h3>Move</h3>
              <ol className="steps">
                {exercise.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <h3>Watch for</h3>
              <p>{exercise.avoid}</p>
            </Disclosure>
          ))}
        </section>
      )}
      {changes.length > 0 && (
        <div className="proposal-changes card">
          <h2>Also changes</h2>
          <dl>
            {changes.map((change) => (
              <div key={change.label}>
                <dt>{change.label}</dt>
                <dd>
                  {change.to}
                  <span>Now: {change.from}</span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {check && check.warnings.length > 0 && (
        <div className="proposal-warnings card">
          <h2>Worth checking</h2>
          <ul>
            {check.warnings.map((warning) => (
              <li key={`${warning.path}:${warning.message}`}>
                {warning.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {check && !check.ok && (
        <div className="error" role="alert">
          <p>
            This plan no longer fits your account. Ask your assistant for a new
            one.
          </p>
          <ul>
            {check.errors.map((problem) => (
              <li key={`${problem.path}:${problem.message}`}>
                {problem.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="finish-bar">
        <p>{acceptText}</p>
        {unsaved && <p>Finish saving your changes before accepting.</p>}
        <div className="proposal-actions">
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
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
