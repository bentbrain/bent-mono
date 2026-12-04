import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@bent/ui/sdk/button";
import { Disclosure } from "@bent/ui/sdk/disclosure";
import { sameData, settingsId } from "@bent/fitness-contracts/domain";
import {
  blankRunStep,
  duplicateRunStep,
  formatRunClock,
  formatRunSummaryStats,
  maximumRunSteps,
  moveRunStep,
  parseRunPlan,
  runCopy,
  runDraft,
  runStepDetail,
  runTimeline,
  runTimelineFromDraft,
  runWeekday,
  runZoneLabels,
} from "@bent/fitness-contracts/running";
import type {
  RunEffortZone,
  RunStepDraft,
  RunTimeline as RunTimelineModel,
  RunTimelineSegment,
  StructuredRun,
} from "@bent/fitness-contracts/running";
import { cva } from "class-variance-authority";
import { cn } from "@bent/ui/utils";
import { saveExtraSession, saveRunPlan } from "@bent/fitness-contracts/week";
import { useAccount } from "./account-context";
import { ChoiceField, TextField } from "./fields";
import { cardVariants } from "./ui/card";
import { onInk } from "./ui/tone";

/** Each run effort zone's fill, for timeline segments, dots and bars. */
export const runZoneFill: Record<RunEffortZone, string> = {
  warmup: "bg-run-warmup",
  recovery: "bg-run-recovery",
  easy: "bg-run-easy",
  tempo: "bg-run-tempo",
  fast: "bg-run-fast",
  other: "bg-run-other",
};

/** A small square in a zone's colour, beside the zone's name. */
function RunZoneDot({
  zone,
  className,
}: {
  zone: RunEffortZone;
  className?: string;
}) {
  return (
    <i
      data-slot="run-zone-dot"
      aria-hidden="true"
      className={cn(
        "inline-block size-2.5 flex-none rounded-[3px]",
        runZoneFill[zone],
        className,
      )}
    />
  );
}

/** The effort zones a run uses, with their names. */
export function RunZoneLegend({
  zones,
  className,
}: {
  zones: readonly RunEffortZone[];
  className?: string;
}) {
  return (
    <ul
      data-slot="run-zone-legend"
      className={cn(
        "m-0 flex list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0 text-xs text-muted-foreground",
        onInk.muted,
        className,
      )}
      aria-label="Effort key"
    >
      {zones.map((zone) => (
        <li key={zone} className="inline-flex items-center gap-1.5">
          <RunZoneDot zone={zone} />
          <span>{runZoneLabels[zone]}</span>
        </li>
      ))}
    </ul>
  );
}

const timelineBarVariants = cva(
  "flex w-full max-w-full items-stretch overflow-hidden bg-muted in-data-[tone=ink]:bg-ink-foreground/10",
  {
    variants: {
      size: {
        default: "h-5.5 gap-px rounded-[7px] sm:gap-0.5",
        compact: "h-4 gap-px rounded-[5px] sm:gap-0.5",
        micro: "h-1.75 gap-0 rounded-[3px]",
      },
    },
  },
);

const segmentVariants = cva(
  "block h-full shrink p-0 transition-[opacity,filter]",
  {
    variants: {
      size: {
        default: "min-w-0.5 rounded-xs sm:min-w-0.75",
        compact: "min-w-0.5 rounded-xs sm:min-w-0.75",
        micro: "min-w-0 rounded-none",
      },
    },
  },
);

function segmentWindow(segment: RunTimelineSegment) {
  if (segment.startSeconds === undefined || segment.endSeconds === undefined)
    return undefined;
  return `${formatRunClock(segment.startSeconds)}–${formatRunClock(segment.endSeconds)}`;
}

function segmentSpoken(segment: RunTimelineSegment, total: number) {
  const window = segmentWindow(segment);
  return [
    `Step ${segment.index + 1} of ${total}`,
    segment.step.name,
    segment.repeatLabel,
    segment.detail,
    window ? `at ${window}` : undefined,
  ]
    .filter(Boolean)
    .join(", ");
}

export function RunTimelineBar({
  timeline,
  size = "default",
  interactive = size !== "micro",
  activeIndex: controlledActive,
  onActiveChange,
  onSelectStep,
  showFormula = false,
  showLegend = false,
  showInlineReadout = false,
  showBreakdown = false,
}: {
  timeline: RunTimelineModel;
  size?: "default" | "compact" | "micro";
  interactive?: boolean;
  activeIndex?: number | null;
  onActiveChange?: (index: number | null) => void;
  onSelectStep?: (index: number) => void;
  showFormula?: boolean;
  showLegend?: boolean;
  showInlineReadout?: boolean;
  showBreakdown?: boolean;
}) {
  const [internalActive, setInternalActive] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const [popoverLeft, setPopoverLeft] = useState<number | null>(null);
  const segRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const trackWrapRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const active =
    controlledActive !== undefined ? controlledActive : internalActive;
  const setActive = (next: number | null) => {
    if (onActiveChange) onActiveChange(next);
    else setInternalActive(next);
  };

  const activeSegment = active !== null ? timeline.segments[active] : undefined;

  const midpoints = useMemo(() => {
    let cursor = 0;
    return timeline.segments.map((segment) => {
      const mid = cursor + segment.fraction / 2;
      cursor += segment.fraction;
      return mid;
    });
  }, [timeline.segments]);

  const activeMid = active !== null ? (midpoints[active] ?? 0.5) : 0.5;
  const showFloatingPopover =
    interactive && Boolean(activeSegment) && !showInlineReadout;

  useLayoutEffect(() => {
    if (!showFloatingPopover || active === null) return;
    const position = () => {
      const wrap = trackWrapRef.current;
      const pop = popoverRef.current;
      if (!wrap || !pop) return;
      const wrapRect = wrap.getBoundingClientRect();
      const segRect = segRefs.current[active]?.getBoundingClientRect();
      const anchorX = segRect
        ? segRect.left - wrapRect.left + segRect.width / 2
        : activeMid * wrapRect.width;
      const popWidth = pop.offsetWidth;
      const maxLeft = Math.max(0, wrapRect.width - popWidth);
      const clamped = Math.max(0, Math.min(maxLeft, anchorX - popWidth / 2));
      setPopoverLeft(clamped);
    };
    position();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(position)
        : undefined;
    if (observer) {
      if (trackWrapRef.current) observer.observe(trackWrapRef.current);
      if (popoverRef.current) observer.observe(popoverRef.current);
    }
    window.addEventListener("resize", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [showFloatingPopover, active, activeMid]);

  const hasRepeats = timeline.groups.some((group) => group.repeats > 1);

  return (
    <div
      data-slot="run-timeline"
      data-active={activeSegment ? "" : undefined}
      className={cn(
        "group/timeline grid max-w-full min-w-0 gap-2",
        size === "micro" && "mt-1 w-full gap-0",
      )}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && !pinned) setActive(null);
      }}
    >
      <div className="relative max-w-full min-w-0" ref={trackWrapRef}>
        <div
          data-slot="run-timeline-bar"
          className={timelineBarVariants({ size })}
          role="group"
          aria-label="Run workout timeline"
        >
          {timeline.segments.map((segment, index) => {
            const isActive = active === index;
            const segmentClass = cn(
              segmentVariants({ size }),
              runZoneFill[segment.zone],
              "group-data-active/timeline:opacity-40",
              isActive &&
                "ring-2 ring-card/85 brightness-106 ring-inset group-data-active/timeline:opacity-100",
            );
            const grow = { flexGrow: segment.fraction, flexBasis: 0 };
            if (!interactive) {
              return (
                <span
                  key={index}
                  data-slot="run-timeline-seg"
                  className={segmentClass}
                  // eslint-disable-next-line fitness/no-inline-style -- Each step's share of the run is known only at runtime.
                  style={grow}
                  aria-hidden="true"
                />
              );
            }
            return (
              <Button
                key={index}
                ref={(node) => {
                  segRefs.current[index] = node;
                }}
                type="button"
                className={segmentClass}
                // eslint-disable-next-line fitness/no-inline-style -- Each step's share of the run is known only at runtime.
                style={grow}
                aria-label={segmentSpoken(segment, timeline.segments.length)}
                aria-pressed={isActive && pinned ? true : undefined}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse") {
                    setPinned(false);
                    setActive(index);
                  }
                }}
                onFocus={() => setActive(index)}
                onBlur={() => {
                  if (!pinned) setActive(null);
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  if (onSelectStep) {
                    setActive(index);
                    onSelectStep(index);
                    return;
                  }
                  if (pinned && active === index) {
                    setPinned(false);
                    setActive(null);
                  } else {
                    setPinned(true);
                    setActive(index);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight") {
                    event.preventDefault();
                    const next = Math.min(
                      timeline.segments.length - 1,
                      index + 1,
                    );
                    setActive(next);
                    segRefs.current[next]?.focus();
                  } else if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    const prev = Math.max(0, index - 1);
                    setActive(prev);
                    segRefs.current[prev]?.focus();
                  } else if (event.key === "Escape") {
                    setPinned(false);
                    setActive(null);
                  }
                }}
              />
            );
          })}
        </div>

        {showFloatingPopover && activeSegment && (
          <div
            ref={popoverRef}
            data-slot="run-timeline-popover"
            className="pointer-events-none absolute bottom-[calc(100%+0.5rem)] z-30 grid max-w-[min(16.25rem,100%)] min-w-45 gap-1.5 rounded-md bg-ink px-3 py-2.5 wrap-anywhere text-ink-foreground shadow-lift dark:border dark:border-ink-border"
            // eslint-disable-next-line fitness/no-inline-style -- The popover follows the hovered step, measured at runtime.
            style={{ left: popoverLeft === null ? 0 : `${popoverLeft}px` }}
            role="tooltip"
          >
            <p className="m-0 flex flex-wrap items-center gap-1.5 text-meta">
              <RunZoneDot zone={activeSegment.zone} />
              <strong className="min-w-0 wrap-anywhere">
                {activeSegment.step.name}
              </strong>
              {activeSegment.repeatLabel && (
                <span className="text-xs text-ink-muted">
                  {activeSegment.repeatLabel}
                </span>
              )}
            </p>
            <dl className="m-0 grid gap-0.75 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-ink-muted">Target</dt>
                <dd className="m-0 font-mono font-semibold">
                  {activeSegment.targetText}
                </dd>
              </div>
              {activeSegment.paceText && (
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">Pace</dt>
                  <dd className="m-0 font-mono font-semibold">
                    {activeSegment.paceText}
                  </dd>
                </div>
              )}
              {segmentWindow(activeSegment) && (
                <div className="flex justify-between gap-3">
                  <dt className="text-ink-muted">Time</dt>
                  <dd className="m-0 font-mono font-semibold">
                    {segmentWindow(activeSegment)}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-ink-muted">Step</dt>
                <dd className="m-0 font-mono font-semibold">
                  {activeSegment.index + 1} of {timeline.segments.length}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>

      {interactive && (showInlineReadout || pinned) && activeSegment && (
        <div
          data-slot="run-timeline-readout"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-sm border border-border bg-muted px-2.5 py-2 text-meta in-data-[tone=ink]:border-ink-foreground/15 in-data-[tone=ink]:bg-ink-foreground/10"
          aria-live="polite"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
            <RunZoneDot zone={activeSegment.zone} />
            <strong>{activeSegment.step.name}</strong>
            {activeSegment.repeatLabel && (
              <span
                className={cn("text-xs text-muted-foreground", onInk.muted)}
              >
                {activeSegment.repeatLabel}
              </span>
            )}
          </span>
          <span
            className={cn(
              "font-mono text-meta text-secondary-foreground",
              onInk.muted,
            )}
          >
            {activeSegment.detail}
            {segmentWindow(activeSegment)
              ? ` · ${segmentWindow(activeSegment)}`
              : ""}
          </span>
        </div>
      )}

      {showFormula && (
        <p
          data-slot="run-timeline-formula"
          className={cn(
            "m-0 text-meta leading-normal wrap-anywhere text-muted-foreground",
            onInk.muted,
          )}
        >
          {timeline.formula}
        </p>
      )}

      {showLegend && timeline.zones.length > 1 && (
        <RunZoneLegend zones={timeline.zones} />
      )}

      {showBreakdown && (
        <div className="grid min-w-0 gap-2">
          <ul
            data-slot="run-group-list"
            className="m-0 grid min-w-0 list-none gap-1 p-0"
          >
            {timeline.groups.map((group) => {
              const isGroupActive =
                active !== null && group.stepIndices.includes(active);
              const primary = group.steps[0];
              if (!primary) return null;
              return (
                <li key={group.index} className="min-w-0">
                  <Button
                    type="button"
                    data-active={isGroupActive ? "" : undefined}
                    className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-sm border border-transparent px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:border-border hover:bg-muted data-active:border-border data-active:bg-muted"
                    onPointerEnter={(event) => {
                      if (event.pointerType === "mouse") {
                        setPinned(false);
                        setActive(group.stepIndices[0] ?? null);
                      }
                    }}
                    onClick={() => {
                      setPinned(true);
                      setActive(group.stepIndices[0] ?? null);
                    }}
                  >
                    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                      <RunZoneDot zone={primary.zone} />
                      <strong className="min-w-0 wrap-anywhere">
                        {group.summary}
                      </strong>
                    </span>
                    <span className="font-mono text-meta wrap-anywhere text-muted-foreground">
                      {group.steps
                        .map((item) => item.paceText ?? item.targetText)
                        .filter(Boolean)
                        .join(" / ")}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
          {hasRepeats && (
            <Disclosure
              className="min-w-0 border-t border-border pt-2"
              summary={`Show all ${timeline.segments.length} steps`}
            >
              <ol className="m-0 mt-2 grid gap-2 pl-5.5 marker:font-bold marker:text-emphasis">
                {timeline.segments.map((segment) => (
                  <li
                    key={segment.index}
                    className="leading-normal wrap-anywhere text-secondary-foreground"
                  >
                    <strong className="text-foreground">
                      {segment.step.name}
                    </strong>{" "}
                    · {runStepDetail(segment.step)}
                  </li>
                ))}
              </ol>
            </Disclosure>
          )}
        </div>
      )}
    </div>
  );
}

export function RunSteps({ run }: { run: StructuredRun }) {
  const timeline = useMemo(() => runTimeline(run), [run]);
  const stats = formatRunSummaryStats(timeline);
  return (
    <div data-slot="run-steps-block" className="grid min-w-0 gap-3">
      {stats && (
        <p className="m-0 font-mono text-meta text-muted-foreground">{stats}</p>
      )}
      <RunTimelineBar
        timeline={timeline}
        showInlineReadout
        showLegend
        showBreakdown
      />
    </div>
  );
}

export function RunPlanEditor({
  day,
  run,
  sessionId,
  addSession,
  onClose,
}: {
  day: string;
  run?: StructuredRun;
  sessionId?: string;
  addSession?: boolean;
  onClose: () => void;
}) {
  const { settings, sync, today } = useAccount();
  const [origin] = useState(() => sync.latest(settingsId));
  const weekday = runWeekday(day);
  const datedSession = Boolean(sessionId || addSession);
  const weekly = !datedSession && weekday && settings.weeklyRuns?.[weekday];
  const dated = settings.dayPlans?.[day]?.run;
  const [repeat, setRepeat] = useState(
    Boolean(weekly && !settings.dayPlans?.[day]),
  );
  const [draft, setDraft] = useState(() =>
    runDraft(run ?? (weekly || undefined)),
  );
  const [error, setError] = useState("");
  const preview = useMemo(
    () => runTimelineFromDraft(draft.name, draft.steps, draft.distance),
    [draft.name, draft.steps, draft.distance],
  );
  const previewStats = preview ? formatRunSummaryStats(preview.timeline) : "";
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  function changeSteps(steps: RunStepDraft[], focus?: RunStepDraft) {
    setDraft((current) => ({ ...current, steps }));
    if (focus)
      requestAnimationFrame(() => document.getElementById(focus.id)?.focus());
  }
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
    const result = sessionId
      ? saveExtraSession(latest.data, day, today, sync.records, {
          id: sessionId,
          run: plan,
        })
      : addSession && plan
        ? saveExtraSession(latest.data, day, today, sync.records, {
            add: { id: crypto.randomUUID(), type: "run", run: plan },
          })
        : saveRunPlan(latest.data, day, today, sync.records, repeat, plan);
    if ("error" in result) setError(result.error);
    else if (sync.put(result.settings, settingsId, origin.revision)) onClose();
    else setError(runCopy.failed);
  }
  return (
    <form
      data-slot="run-plan-editor"
      className={cn(
        cardVariants(),
        "grid grid-cols-1 gap-3.5 sm:grid-cols-2 [&>*]:min-w-0",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        const result = parseRunPlan(draft.name, draft.steps, draft.distance);
        if (result.run) save(result.run);
        else setError(result.error);
      }}
    >
      <h2
        ref={heading}
        tabIndex={-1}
        data-page-focus
        className="col-span-full m-0 text-section-title"
      >
        {run ? runCopy.edit : runCopy.schedule}
      </h2>
      {preview && (
        <div className="col-span-full grid gap-2 rounded-md border border-border bg-muted px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-eyebrow text-muted-foreground uppercase">
              Live preview
            </span>
            {previewStats && (
              <span className="font-mono text-meta text-muted-foreground">
                {previewStats}
              </span>
            )}
          </div>
          <RunTimelineBar
            timeline={preview.timeline}
            showFormula
            onSelectStep={(segmentIndex) => {
              const draftIndex = preview.stepMap[segmentIndex];
              const target =
                draftIndex !== undefined ? draft.steps[draftIndex] : undefined;
              if (target) {
                const node = document.getElementById(target.id);
                node?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                node?.focus();
              }
            }}
          />
        </div>
      )}
      <TextField
        label={runCopy.name}
        required
        maxLength={160}
        value={draft.name}
        onValueChange={(name) => setDraft((current) => ({ ...current, name }))}
      />
      {!datedSession && (
        <ChoiceField
          label={runCopy.frequency}
          value={repeat ? "weekly" : "once"}
          items={[
            { value: "once", label: runCopy.once },
            { value: "weekly", label: runCopy.weekly(weekday) },
          ]}
          onValueChange={(value) => setRepeat(value === "weekly")}
        />
      )}
      <TextField
        label={runCopy.distance}
        type="number"
        min={0.001}
        max={500}
        step={0.001}
        value={draft.distance}
        aria-describedby="run-distance-help"
        onValueChange={(distance) =>
          setDraft((current) => ({ ...current, distance }))
        }
      />
      <p
        className="col-span-full m-0 text-meta text-muted-foreground"
        id="run-distance-help"
      >
        {runCopy.distanceHelp}
      </p>
      <p className="col-span-full m-0 text-meta text-muted-foreground">
        {runCopy.optionalPace}
      </p>
      {draft.steps.map((step, index) => {
        const label = `Step ${index + 1}`;
        return (
          <fieldset
            className="col-span-full m-0 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,13.75rem),1fr))] gap-3 rounded-md border border-border bg-card p-3.5 focus-visible:outline-2"
            key={step.id}
            id={step.id}
            tabIndex={-1}
          >
            <legend className="px-1.5 font-semibold">{label}</legend>
            <TextField
              label={runCopy.stepName}
              context={label}
              value={step.name}
              required
              maxLength={80}
              onValueChange={(name) => update(index, { name })}
            />
            <ChoiceField
              label={runCopy.stepTarget}
              context={label}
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
              context={label}
              type="number"
              min={1}
              max={step.metric === "time" ? 14400 : 50000}
              required
              value={step.target}
              onValueChange={(target) => update(index, { target })}
            />
            <TextField
              label={runCopy.fasterPace}
              context={label}
              value={step.fast}
              placeholder="4:45"
              onValueChange={(fast) => update(index, { fast })}
            />
            <TextField
              label={runCopy.slowerPace}
              context={label}
              value={step.slow}
              placeholder="5:00"
              onValueChange={(slow) => update(index, { slow })}
            />
            <div className="col-span-full flex flex-wrap gap-2">
              <Button
                type="button"
                appearance="outline"
                size="sm"
                aria-label={`${runCopy.up} (${label})`}
                disabled={index === 0}
                onClick={() =>
                  changeSteps(moveRunStep(draft.steps, index, -1), step)
                }
              >
                {runCopy.up}
              </Button>
              <Button
                type="button"
                appearance="outline"
                size="sm"
                aria-label={`${runCopy.down} (${label})`}
                disabled={index + 1 === draft.steps.length}
                onClick={() =>
                  changeSteps(moveRunStep(draft.steps, index, 1), step)
                }
              >
                {runCopy.down}
              </Button>
              <Button
                type="button"
                appearance="outline"
                size="sm"
                aria-label={`${runCopy.duplicate} (${label})`}
                disabled={draft.steps.length >= maximumRunSteps}
                onClick={() => {
                  const steps = duplicateRunStep(draft.steps, index);
                  changeSteps(steps, steps[index + 1]);
                }}
              >
                {runCopy.duplicate}
              </Button>
              <Button
                type="button"
                appearance="outline"
                size="sm"
                aria-label={`${runCopy.remove} (${label})`}
                disabled={draft.steps.length <= 1}
                onClick={() => {
                  const steps = draft.steps.filter((_, i) => i !== index);
                  changeSteps(steps, steps[index] ?? steps[index - 1]);
                }}
              >
                {runCopy.remove}
              </Button>
            </div>
          </fieldset>
        );
      })}
      <div className="col-span-full flex flex-wrap gap-2">
        <Button
          type="button"
          appearance="outline"
          disabled={draft.steps.length >= maximumRunSteps}
          onClick={() => {
            const step = blankRunStep();
            changeSteps([...draft.steps, step], step);
          }}
        >
          {runCopy.add}
        </Button>
      </div>
      {error && (
        <p
          role="alert"
          className="col-span-full m-0 text-meta font-semibold text-missed-soft-foreground"
        >
          {error}
        </p>
      )}
      <div className="col-span-full flex flex-wrap gap-2 border-t border-border pt-4 [&>*]:flex-auto sm:[&>*]:flex-none">
        <Button type="submit" appearance="primary">
          {runCopy.save}
        </Button>
        {!datedSession && (repeat ? weekly : dated) && (
          <Button type="button" appearance="outline" onClick={() => save(null)}>
            {repeat ? runCopy.clear : runCopy.reset}
          </Button>
        )}
        <Button type="button" appearance="outline" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
