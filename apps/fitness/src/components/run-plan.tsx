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
  RunStepDraft,
  RunTimeline as RunTimelineModel,
  RunTimelineSegment,
  StructuredRun,
} from "@bent/fitness-contracts/running";
import { saveExtraSession, saveRunPlan } from "@bent/fitness-contracts/week";
import { useAccount } from "./account-context";
import { ChoiceField, TextField } from "./fields";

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
      className={`run-timeline is-${size}${activeSegment ? " has-active" : ""}`}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && !pinned) setActive(null);
      }}
    >
      <div className="run-timeline-track-wrap" ref={trackWrapRef}>
        <div
          className="run-timeline-bar"
          role="group"
          aria-label="Run workout timeline"
        >
          {timeline.segments.map((segment, index) => {
            const isActive = active === index;
            const style = {
              flexGrow: segment.fraction,
              flexBasis: 0,
            };
            if (!interactive) {
              return (
                <span
                  key={index}
                  className={`run-timeline-seg is-${segment.zone}`}
                  style={style}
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
                className={`run-timeline-seg is-${segment.zone}${isActive ? " is-active" : ""}`}
                style={style}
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
            className="run-timeline-popover"
            style={{ left: popoverLeft === null ? 0 : `${popoverLeft}px` }}
            role="tooltip"
          >
            <p className="run-timeline-popover-head">
              <i className={`run-zone-dot is-${activeSegment.zone}`} />
              <strong>{activeSegment.step.name}</strong>
              {activeSegment.repeatLabel && (
                <span>{activeSegment.repeatLabel}</span>
              )}
            </p>
            <dl className="run-timeline-popover-meta">
              <div>
                <dt>Target</dt>
                <dd>{activeSegment.targetText}</dd>
              </div>
              {activeSegment.paceText && (
                <div>
                  <dt>Pace</dt>
                  <dd>{activeSegment.paceText}</dd>
                </div>
              )}
              {segmentWindow(activeSegment) && (
                <div>
                  <dt>Time</dt>
                  <dd>{segmentWindow(activeSegment)}</dd>
                </div>
              )}
              <div>
                <dt>Step</dt>
                <dd>
                  {activeSegment.index + 1} of {timeline.segments.length}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>

      {interactive && (showInlineReadout || pinned) && activeSegment && (
        <div className="run-timeline-readout" aria-live="polite">
          <span className="run-timeline-readout-title">
            <i className={`run-zone-dot is-${activeSegment.zone}`} />
            <strong>{activeSegment.step.name}</strong>
            {activeSegment.repeatLabel && (
              <span className="run-timeline-readout-rep">
                {activeSegment.repeatLabel}
              </span>
            )}
          </span>
          <span className="run-timeline-readout-meta">
            {activeSegment.detail}
            {segmentWindow(activeSegment)
              ? ` · ${segmentWindow(activeSegment)}`
              : ""}
          </span>
        </div>
      )}

      {showFormula && (
        <p className="run-timeline-formula">{timeline.formula}</p>
      )}

      {showLegend && timeline.zones.length > 1 && (
        <ul className="run-zone-legend" aria-label="Effort key">
          {timeline.zones.map((zone) => (
            <li key={zone}>
              <i className={`run-zone-dot is-${zone}`} aria-hidden="true" />
              <span>{runZoneLabels[zone]}</span>
            </li>
          ))}
        </ul>
      )}

      {showBreakdown && (
        <div className="run-timeline-breakdown">
          <ul className="run-group-list">
            {timeline.groups.map((group) => {
              const isGroupActive =
                active !== null && group.stepIndices.includes(active);
              const primary = group.steps[0];
              if (!primary) return null;
              return (
                <li key={group.index}>
                  <Button
                    type="button"
                    className={`run-group-row${isGroupActive ? " is-active" : ""}`}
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
                    <span className="run-group-title">
                      <i
                        className={`run-zone-dot is-${primary.zone}`}
                        aria-hidden="true"
                      />
                      <strong>{group.summary}</strong>
                    </span>
                    <span className="run-group-detail">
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
              className="run-all-steps"
              summary={`Show all ${timeline.segments.length} steps`}
            >
              <ol className="steps">
                {timeline.segments.map((segment) => (
                  <li key={segment.index}>
                    <strong>{segment.step.name}</strong> ·{" "}
                    {runStepDetail(segment.step)}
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
    <div className="run-steps-block">
      {stats && <p className="subtitle">{stats}</p>}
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
      className="card form-grid run-plan-editor"
      onSubmit={(event) => {
        event.preventDefault();
        const result = parseRunPlan(draft.name, draft.steps, draft.distance);
        if (result.run) save(result.run);
        else setError(result.error);
      }}
    >
      <h2 ref={heading} tabIndex={-1} data-page-focus>
        {run ? runCopy.edit : runCopy.schedule}
      </h2>
      {preview && (
        <div className="run-editor-preview">
          <div className="run-editor-preview-head">
            <span className="eyebrow">Live preview</span>
            {previewStats && (
              <span className="run-meta-stats">{previewStats}</span>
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
      <p className="subtitle" id="run-distance-help">
        {runCopy.distanceHelp}
      </p>
      <p className="subtitle">{runCopy.optionalPace}</p>
      {draft.steps.map((step, index) => {
        const label = `Step ${index + 1}`;
        return (
          <fieldset
            className="form-grid run-step-editor"
            key={step.id}
            id={step.id}
            tabIndex={-1}
          >
            <legend>{label}</legend>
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
            <div className="now-actions">
              <Button
                type="button"
                appearance="outline"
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
      <div className="now-actions">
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
      {error && <p role="alert">{error}</p>}
      <div className="now-actions">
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
