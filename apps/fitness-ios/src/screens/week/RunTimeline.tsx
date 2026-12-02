import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, View } from "react-native";
import type { ViewInstance } from "react-native";
import {
  formatRunClock,
  formatRunSummaryStats,
  runStepDetail,
  runTimeline,
  runZoneLabels,
} from "@bent/fitness-contracts/running";
import type {
  RunEffortZone,
  RunTimeline as RunTimelineModel,
  RunTimelineSegment,
  StructuredRun,
} from "@bent/fitness-contracts/running";
import { haptic } from "../../ui/haptics";
import { AppText } from "../../ui/Text";
import { cn, shape } from "../../ui/typography";
import { segmentIndexAtOffset } from "./logic";
import type { SegmentBounds } from "./logic";

const zoneBackground: Record<RunEffortZone, string> = {
  warmup: "bg-run-warmup",
  recovery: "bg-run-recovery",
  easy: "bg-run-easy",
  tempo: "bg-run-tempo",
  fast: "bg-run-fast",
  other: "bg-run-other",
};

function segmentWindow(segment: RunTimelineSegment) {
  if (segment.startSeconds === undefined || segment.endSeconds === undefined) return undefined;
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
  showReadout = false,
  showFormula = false,
  showLegend = false,
  showBreakdown = false,
  onSelectStep,
}: {
  timeline: RunTimelineModel;
  size?: "default" | "compact" | "micro";
  interactive?: boolean;
  showReadout?: boolean;
  showFormula?: boolean;
  showLegend?: boolean;
  showBreakdown?: boolean;
  onSelectStep?: (index: number) => void;
}) {
  const [selected, setSelected] = useState<number | null>(showReadout ? 0 : null);
  const [showAllSteps, setShowAllSteps] = useState(false);
  const selectedRef = useRef<number | null>(selected);
  const trackRef = useRef<ViewInstance>(null);
  const trackPageX = useRef<number | null>(null);
  const trackWidth = useRef(0);
  const segmentBounds = useRef<(SegmentBounds | undefined)[]>([]);
  const segmentsRef = useRef(timeline.segments);
  const onSelectStepRef = useRef(onSelectStep);
  const interactiveRef = useRef(interactive);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  useEffect(() => {
    segmentsRef.current = timeline.segments;
    segmentBounds.current = segmentBounds.current.slice(0, timeline.segments.length);
  }, [timeline.segments]);
  useEffect(() => {
    onSelectStepRef.current = onSelectStep;
  }, [onSelectStep]);
  useEffect(() => {
    interactiveRef.current = interactive;
  }, [interactive]);

  const current = selected !== null && selected < timeline.segments.length ? selected : null;
  const activeSegment = current !== null ? timeline.segments[current] : undefined;
  const hasRepeats = timeline.groups.some((group) => group.repeats > 1);

  const selectIndex = (next: number, commit: boolean) => {
    const changed = selectedRef.current !== next;
    selectedRef.current = next;
    setSelected(next);
    if (changed) haptic("selection");
    if (commit) onSelectStepRef.current?.(next);
  };

  const pickAt = (locationX: number, commit: boolean) => {
    if (!interactiveRef.current) return;
    const next = segmentIndexAtOffset(segmentBounds.current, locationX, segmentsRef.current, trackWidth.current);
    selectIndex(next, commit);
  };

  const pickAtRef = useRef(pickAt);
  useEffect(() => {
    pickAtRef.current = pickAt;
  });

  // Outer View claims horizontal scrubs via capture so Pressable never overwrites
  // panHandlers and vertical ScrollView drags continue uninterrupted. Editor focus
  // commits only on release or tap so scrubbing never pops the keyboard mid-drag.
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponderCapture: (_, gesture) =>
          interactiveRef.current && Math.abs(gesture.dx) > Math.abs(gesture.dy) && Math.abs(gesture.dx) > 6,
        onPanResponderGrant: (event) => {
          const { locationX, pageX } = event.nativeEvent;
          trackRef.current?.measureInWindow((x) => {
            trackPageX.current = x;
          });
          pickAtRef.current(trackPageX.current !== null ? pageX - trackPageX.current : locationX, false);
        },
        onPanResponderMove: (event) => {
          const { locationX, pageX } = event.nativeEvent;
          pickAtRef.current(trackPageX.current !== null ? pageX - trackPageX.current : locationX, false);
        },
        onPanResponderRelease: (event) => {
          const { locationX, pageX } = event.nativeEvent;
          pickAtRef.current(trackPageX.current !== null ? pageX - trackPageX.current : locationX, true);
        },
        onPanResponderTerminationRequest: () => true,
      }),
    [],
  );

  const dense = timeline.segments.length > 20;
  const height = size === "micro" ? 7 : size === "compact" ? 15 : 24;
  const radius = size === "micro" ? 3 : size === "compact" ? 5 : 7;
  const gap = size === "micro" ? 0 : dense ? 1 : 2;
  const minSegWidth = size === "micro" ? 0 : dense ? 2 : 5;

  return (
    <View className={size === "micro" ? "w-full" : "gap-2.5"}>
      <View
        ref={trackRef}
        {...(interactive ? panResponder.panHandlers : {})}
        onLayout={(event) => {
          trackWidth.current = event.nativeEvent.layout.width;
          trackRef.current?.measureInWindow((x) => {
            trackPageX.current = x;
          });
        }}
        className="w-full"
      >
        <Pressable
          disabled={!interactive}
          onPress={(event) => pickAt(event.nativeEvent.locationX, true)}
          accessible={interactive}
          accessibilityRole={interactive ? "adjustable" : undefined}
          accessibilityLabel={interactive ? "Run workout timeline" : undefined}
          accessibilityHint={interactive ? "Swipe up or down to read each step." : undefined}
          accessibilityValue={
            interactive && activeSegment
              ? { text: segmentSpoken(activeSegment, timeline.segments.length) }
              : interactive
                ? { text: timeline.formula }
                : undefined
          }
          accessibilityActions={interactive ? [{ name: "increment" }, { name: "decrement" }] : undefined}
          onAccessibilityAction={(event) => {
            if (!interactive || !timeline.segments.length) return;
            const delta = event.nativeEvent.actionName === "increment" ? 1 : -1;
            const base = current ?? (delta > 0 ? -1 : timeline.segments.length);
            const next = Math.max(0, Math.min(timeline.segments.length - 1, base + delta));
            selectIndex(next, true);
          }}
          className="w-full flex-row overflow-hidden bg-card-alt"
          style={{ height, borderRadius: radius, gap }}
        >
          {timeline.segments.map((segment, index) => {
            const isActive = current === index;
            const dimmed = interactive && current !== null && !isActive;
            return (
              <View
                key={index}
                pointerEvents="none"
                onLayout={(event) => {
                  const { x, width } = event.nativeEvent.layout;
                  segmentBounds.current[index] = { x, width };
                }}
                className={cn(zoneBackground[segment.zone], dimmed && "opacity-35")}
                style={{
                  flexGrow: segment.fraction,
                  flexBasis: 0,
                  minWidth: minSegWidth,
                  borderRadius: size === "micro" ? 0 : 2,
                }}
              />
            );
          })}
        </Pressable>
      </View>

      {interactive && activeSegment && (showReadout || current !== null) ? (
        <View
          className="gap-1 bg-card-alt px-3 py-2"
          style={{ borderRadius: shape.control, borderCurve: "continuous" }}
        >
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-1 flex-row items-center gap-2">
              <View className={cn("h-2.5 w-2.5 rounded-sm", zoneBackground[activeSegment.zone])} />
              <AppText textRole="footnote" weight="semibold" className="shrink">
                {activeSegment.step.name}
                {activeSegment.repeatLabel ? ` · ${activeSegment.repeatLabel}` : ""}
              </AppText>
            </View>
            <AppText textRole="caption" tone="muted">
              {activeSegment.index + 1}/{timeline.segments.length}
            </AppText>
          </View>
          <AppText textRole="footnote" tone="secondary">
            {activeSegment.detail}
            {segmentWindow(activeSegment) ? ` · ${segmentWindow(activeSegment)}` : ""}
          </AppText>
        </View>
      ) : null}

      {showFormula ? (
        <AppText textRole="footnote" tone="secondary">
          {timeline.formula}
        </AppText>
      ) : null}

      {showLegend && timeline.zones.length > 1 ? (
        <View className="flex-row flex-wrap gap-x-3 gap-y-1">
          {timeline.zones.map((zone) => (
            <View key={zone} className="flex-row items-center gap-1.5">
              <View className={cn("h-2.5 w-2.5 rounded-sm", zoneBackground[zone])} />
              <AppText textRole="caption" tone="muted">
                {runZoneLabels[zone]}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      {showBreakdown ? (
        <View className="gap-1">
          {timeline.groups.map((group) => {
            const isGroupActive = current !== null && group.stepIndices.includes(current);
            const primary = group.steps[0];
            if (!primary) return null;
            const detail = group.steps
              .map((item) => item.paceText ?? item.targetText)
              .filter(Boolean)
              .join(" / ");
            return (
              <Pressable
                key={group.index}
                accessibilityRole="button"
                accessibilityState={{ selected: isGroupActive }}
                onPress={() => {
                  const first = group.stepIndices[0];
                  if (first !== undefined) selectIndex(first, true);
                }}
                className={cn(
                  "flex-row items-center justify-between gap-2 px-2.5 py-2",
                  isGroupActive ? "bg-card-alt" : "bg-transparent",
                )}
                style={{ borderRadius: shape.control, borderCurve: "continuous" }}
              >
                <View className="flex-1 flex-row items-center gap-2">
                  <View className={cn("h-2.5 w-2.5 rounded-sm", zoneBackground[primary.zone])} />
                  <AppText textRole="footnote" weight="semibold" className="flex-1">
                    {group.summary}
                  </AppText>
                </View>
                <AppText textRole="caption" tone="muted">
                  {detail}
                </AppText>
              </Pressable>
            );
          })}
          {hasRepeats ? (
            <View className="mt-1 border-t border-border pt-2">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showAllSteps }}
                onPress={() => setShowAllSteps((value) => !value)}
                className="py-1"
              >
                <AppText textRole="footnote" weight="semibold" tone="primary">
                  {showAllSteps ? "Hide individual steps" : `Show all ${timeline.segments.length} steps`}
                </AppText>
              </Pressable>
              {showAllSteps ? (
                <View className="mt-2 gap-1">
                  {timeline.segments.map((segment) => (
                    <AppText key={segment.index} textRole="footnote">
                      <AppText textRole="footnote" weight="semibold" tone="primary">
                        {segment.index + 1}.{" "}
                      </AppText>
                      <AppText textRole="footnote" weight="semibold">
                        {segment.step.name}
                      </AppText>{" "}
                      · {runStepDetail(segment.step)}
                    </AppText>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function RunStepsTimeline({ run }: { run: StructuredRun }) {
  const timeline = useMemo(() => runTimeline(run), [run]);
  const stats = formatRunSummaryStats(timeline);
  return (
    <View className="gap-2.5">
      {stats ? (
        <AppText textRole="footnote" tone="secondary">
          {stats}
        </AppText>
      ) : null}
      <RunTimelineBar timeline={timeline} showReadout showLegend showBreakdown />
    </View>
  );
}
