import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode, Ref, RefObject } from "react";
import { bindLayer } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";
import { cva } from "class-variance-authority";
import { cn } from "@bent/ui/utils";
import { chartScrubber } from "./chart-scrubber";

const { Root: ChartSlider } = createParts(chartScrubber, { root: "div" });

/** How a popover row's key looks: the chart line, a dashed line or a bar. */
type ChartMarker = "line" | "dash" | "bar" | "target";

/** What the popover shows for one point. */
export type ChartDetail = {
  title: string;
  rows: { label: string; value: string; marker?: ChartMarker }[];
};

/** The index of the point whose x is closest to `x`, or null without points. */
export function nearestIndex(xs: number[], x: number) {
  let best: number | null = null;
  for (const [index, value] of xs.entries())
    if (best === null || Math.abs(value - x) < Math.abs((xs[best] ?? 0) - x))
      best = index;
  return best;
}

/**
 * Where the popover goes inside its chart: beside the point, on the right
 * when it fits and otherwise on the left, level with the point, and always
 * within the chart's width and height when the card is smaller than them.
 */
export function placeCard({
  anchorX,
  anchorY,
  cardWidth,
  cardHeight,
  width,
  height,
  gap = 12,
}: {
  anchorX: number;
  anchorY: number;
  cardWidth: number;
  cardHeight: number;
  width: number;
  height: number;
  gap?: number;
}) {
  const clamp = (value: number, max: number) =>
    Math.max(0, Math.min(value, Math.max(0, max)));
  const right = anchorX + gap;
  const left = right + cardWidth <= width ? right : anchorX - gap - cardWidth;
  return {
    left: clamp(left, width - cardWidth),
    top: clamp(anchorY - cardHeight / 2, height - cardHeight),
  };
}

/** A popover row's key: a solid swatch, or a dashed line. */
const markerVariants = cva("w-2.5 flex-none", {
  variants: {
    marker: {
      line: "h-2.5 rounded-[3px] bg-emphasis",
      bar: "h-2.5 rounded-[3px] bg-chart-1",
      dash: "h-0 border-t-2 border-dashed border-secondary-foreground",
      target: "h-0 border-t-2 border-dashed border-secondary-foreground",
    },
  },
});

/**
 * The card's look. Over a chart it floats beside the point; with
 * `data-flow` it sits below the chart in the page instead.
 */
const chartCardClass =
  "absolute top-0 left-0 z-2 max-w-[min(16rem,100%)] min-w-[9.5rem] rounded-sm border border-border bg-card px-2.5 py-2 text-[0.75rem]/[1.35] text-foreground shadow-lift data-flow:static data-flow:mt-2 data-flow:max-w-none data-flow:transform-none data-flow:shadow-none";

/** The popover's text as one sentence, for screen readers. */
export function spokenDetail(detail: ChartDetail) {
  return `${detail.title}: ${detail.rows.map((row) => `${row.label} ${row.value}`).join(", ")}.`;
}

/** The card a chart shows for its selected point. */
export function ChartCard({
  detail,
  cardRef,
  className,
  flow,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  detail: ChartDetail;
  cardRef?: Ref<HTMLDivElement>;
  className?: string;
  /** Shows the card below its chart, in the page, rather than over it. */
  flow?: boolean;
  /** Presses and drags on the card, passed on so they select the points beneath it. */
  onPointerDown?: (event: PointerEvent<Element>) => void;
  onPointerMove?: (event: PointerEvent<Element>) => void;
  onPointerUp?: (event: PointerEvent<Element>) => void;
  onPointerCancel?: (event: PointerEvent<Element>) => void;
}) {
  return (
    <div
      data-slot="chart-card"
      data-flow={flow ? "" : undefined}
      className={cn(chartCardClass, className)}
      ref={cardRef}
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <p className="mt-0 mb-1 font-[650]">{detail.title}</p>
      <dl className="m-0 grid gap-0.5">
        {detail.rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-3">
            <dt className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              {row.marker && (
                <i
                  data-slot="chart-marker"
                  className={markerVariants({ marker: row.marker })}
                />
              )}
              {row.label}
            </dt>
            <dd className="m-0 font-[650] whitespace-nowrap tabular-nums">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * What a touch has turned into once it moves: still a possible tap, a
 * sideways scrub that selects points, or a vertical scroll the page handles.
 */
export function touchIntent(dx: number, dy: number, slop = 8) {
  if (Math.abs(dx) < slop && Math.abs(dy) < slop) return "pending";
  return Math.abs(dx) > Math.abs(dy) ? "scrub" : "scroll";
}

/** Whether a card of this size fits over a chart of this size. */
export function cardFits(
  card: { width: number; height: number },
  chart: { width: number; height: number },
) {
  return card.width <= chart.width && card.height <= chart.height;
}

/**
 * Keeps an open card beside its anchor, a point in viewport coordinates,
 * and places it again whenever the chart or the card changes size. A card
 * that doesn't fit over the chart, such as on a short chart or with larger
 * text, shows below the chart in the page instead, so it never covers
 * labels outside the chart. `chart` is the plotted area the card goes over.
 */
function useCardPlacement(
  frame: RefObject<HTMLElement | null>,
  card: RefObject<HTMLElement | null>,
  anchor: (() => { x: number; y: number } | undefined) | undefined,
  chart: RefObject<Element | null> = frame,
) {
  const latest = useRef(anchor);
  latest.current = anchor;
  const place = useRef(() => {
    const at = latest.current?.();
    const element = card.current;
    if (!at || !frame.current || !element || !chart.current) return;
    const box = frame.current.getBoundingClientRect();
    const plot = chart.current.getBoundingClientRect();
    // Measured over the chart, so the fit doesn't depend on where it showed last.
    delete element.dataset.flow;
    element.style.transform = "";
    const size = { width: element.offsetWidth, height: element.offsetHeight };
    if (!cardFits(size, plot)) {
      element.dataset.flow = "";
      return;
    }
    const { left, top } = placeCard({
      anchorX: at.x - box.left,
      anchorY: at.y - box.top,
      cardWidth: size.width,
      cardHeight: size.height,
      width: plot.width,
      height: plot.height,
    });
    element.style.transform = `translate(${left + plot.left - box.left}px, ${top + plot.top - box.top}px)`;
  });
  useLayoutEffect(() => place.current());
  const open = Boolean(anchor);
  useEffect(() => {
    if (!open || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => place.current());
    // The chart, not the frame: a card below the chart makes the frame taller.
    for (const element of [chart.current, card.current])
      if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [open, chart, card]);
}

/**
 * Closes an open card on Escape, wherever focus is, and on a press outside
 * the chart. The open chart joins UI SDK's layer stack, so Escape closes a
 * menu or dialog opened over it first. A touch outside closes it as soon as
 * it starts, so scrolling the page away from a chart closes its card too.
 */
export function useDismiss(
  open: boolean,
  close: () => void,
  frame: RefObject<HTMLElement | null>,
) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const element = frame.current;
    if (!open || !element) return;
    const unbind = bindLayer(element, { onDismiss: () => latest.current() });
    // UI SDK waits for the click a tap makes, which a scroll never sends.
    const onTouch = (event: globalThis.PointerEvent) => {
      if (
        event.pointerType === "touch" &&
        event.target instanceof Node &&
        !element.contains(event.target)
      )
        latest.current();
    };
    document.addEventListener("pointerdown", onTouch);
    return () => {
      unbind();
      document.removeEventListener("pointerdown", onTouch);
    };
  }, [open, frame]);
}

/**
 * An SVG chart that shows a cursor and a popover for the point nearest the
 * pointer. Hover over it, or tap it or drag sideways across it on a touch
 * screen; a vertical drag scrolls the page. A slider over the chart takes
 * keyboard focus: the arrow keys, Home and End move between points and
 * screen readers read each one. Escape, a press elsewhere, moving focus
 * away or moving the mouse off the chart hides the popover; the popover
 * stays while the pointer is over it. `points` are in the SVG's viewBox units,
 * each with a key that stays the same when other points come and go, so a
 * selection follows its point and clears when the point leaves the chart.
 */
export function ChartPopover({
  width,
  height,
  points,
  detail,
  label,
  name,
  slot,
  className,
  frameClassName,
  plot = { top: 0, bottom: height },
  children,
}: {
  width: number;
  height: number;
  points: { key: string; x: number; y: number }[];
  detail: (index: number) => ChartDetail;
  /** The chart's summary, read as the image's name. */
  label: string;
  /** What the points are, such as "Weigh-in chart", read as the slider's name. */
  name: string;
  /** The chart's `data-slot`, such as "weight-chart". */
  slot: string;
  /** Classes for the chart's SVG. */
  className?: string;
  /** Classes for the frame around the chart, its slider and its card. */
  frameClassName?: string;
  /** The cursor's vertical extent, in viewBox units. */
  plot?: { top: number; bottom: number };
  children: ReactNode;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const found =
    selectedKey === null
      ? -1
      : points.findIndex((each) => each.key === selectedKey);
  const selected = found < 0 ? null : found;
  const setSelected = (index: number | null) =>
    setSelectedKey(index === null ? null : (points[index]?.key ?? null));
  // A selected point that left the chart, such as after a sync, stays cleared.
  useEffect(() => {
    if (selectedKey !== null && found < 0) setSelectedKey(null);
  }, [selectedKey, found]);
  const frame = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const touch = useRef<{
    id: number;
    x: number;
    y: number;
    before: string | null;
    scrubbing: boolean;
  } | null>(null);
  // Whether the mouse made the selection, so leaving the chart clears only that.
  const byMouse = useRef(false);
  // A press in the chart moves focus off the slider; that blur keeps the
  // selection the press makes.
  const pressing = useRef(false);
  const hint = useId();
  const point = selected === null ? undefined : points[selected];
  const shown = point && selected !== null ? detail(selected) : undefined;

  useCardPlacement(
    frame,
    card,
    point
      ? () => {
          const matrix = svg.current?.getScreenCTM();
          return matrix
            ? new DOMPoint(point.x, point.y).matrixTransform(matrix)
            : undefined;
        }
      : undefined,
    svg,
  );
  useDismiss(selected !== null, () => setSelected(null), frame);

  const nearest = (event: PointerEvent<Element>) => {
    const matrix = svg.current?.getScreenCTM()?.inverse();
    if (!matrix) return selected;
    const at = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      matrix,
    );
    return nearestIndex(
      points.map((p) => p.x),
      at.x,
    );
  };

  const choose = (event: PointerEvent<Element>) => {
    byMouse.current = event.pointerType === "mouse";
    setSelected(nearest(event));
  };

  const onPointerDown = (event: PointerEvent<Element>) => {
    pressing.current = true;
    setTimeout(() => {
      pressing.current = false;
    }, 0);
    if (event.pointerType !== "touch") return choose(event);
    // A touch selects on release, or once it moves sideways.
    touch.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      before: selectedKey,
      scrubbing: false,
    };
  };

  const onPointerMove = (event: PointerEvent<Element>) => {
    if (event.pointerType !== "touch") return choose(event);
    const current = touch.current;
    if (!current || current.id !== event.pointerId) return;
    if (!current.scrubbing) {
      const intent = touchIntent(
        event.clientX - current.x,
        event.clientY - current.y,
      );
      if (intent === "pending") return;
      if (intent === "scroll") {
        touch.current = null;
        return;
      }
      current.scrubbing = true;
    }
    choose(event);
  };

  const onPointerUp = (event: PointerEvent<Element>) => {
    const current = touch.current;
    if (!current || current.id !== event.pointerId) return;
    touch.current = null;
    if (!current.scrubbing) choose(event);
  };

  const onPointerCancel = (event: PointerEvent<Element>) => {
    const current = touch.current;
    if (!current || current.id !== event.pointerId) return;
    touch.current = null;
    setSelectedKey(current.before);
  };

  return (
    <div
      data-slot="chart-frame"
      className={cn("relative", frameClassName)}
      ref={frame}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && byMouse.current) setSelected(null);
      }}
    >
      <svg
        ref={svg}
        data-slot={slot}
        // Sideways drags select points; vertical drags scroll the page.
        className={cn("touch-pan-y", className)}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        {children}
        {point && (
          <g data-slot="chart-cursor" aria-hidden="true">
            <line
              className="stroke-border-strong stroke-1"
              vectorEffect="non-scaling-stroke"
              x1={point.x}
              x2={point.x}
              y1={plot.top}
              y2={plot.bottom}
            />
            <circle
              className="fill-emphasis stroke-card stroke-3"
              vectorEffect="non-scaling-stroke"
              cx={point.x}
              cy={point.y}
              r="6.5"
            />
          </g>
        )}
      </svg>
      <ChartSlider
        // Over the chart, so its focus ring outlines the chart.
        className="pointer-events-none absolute inset-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emphasis"
        aria-label={name}
        aria-describedby={hint}
        value={selected}
        count={points.length}
        // From this render, so an edited point reads its new values.
        text={shown ? spokenDetail(shown) : undefined}
        point={(index) => {
          const each = detail(index);
          return { title: each.title, text: spokenDetail(each) };
        }}
        onPick={() => {
          // Keys and an agent's steps make the selection, even of the
          // point the mouse is over.
          byMouse.current = false;
        }}
        onValueChange={setSelected}
        onBlur={() => {
          if (!pressing.current) setSelected(null);
        }}
      />
      <p id={hint} className="sr-only">
        Use the left and right arrow keys to read each point.
      </p>
      {/* The card stays while the pointer is over it, and a press on it
          selects the point beneath, so it never blocks another point. */}
      {shown && (
        <ChartCard
          detail={shown}
          cardRef={card}
          className="touch-pan-y"
          onPointerDown={onPointerDown}
          onPointerMove={(event) => {
            // Only a touch drag scrubs from the card; a mouse over it leaves
            // the selection as it is.
            if (event.pointerType === "touch") onPointerMove(event);
          }}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        />
      )}
    </div>
  );
}
