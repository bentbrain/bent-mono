import { createChange, definePrimitive } from "@ui-sdk/core";
import type { ChangeDetails } from "@ui-sdk/core";

/** The next selected index for a key, or undefined when the key does nothing. */
export function keySelection(
  key: string,
  selected: number | null,
  count: number,
): number | null | undefined {
  if (!count) return undefined;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return selected === null ? 0 : Math.min(count - 1, selected + 1);
    case "ArrowLeft":
    case "ArrowUp":
      return selected === null ? count - 1 : Math.max(0, selected - 1);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "Escape":
      return selected === null ? undefined : null;
    default:
      return undefined;
  }
}

/** Why a chart's selected point changed. */
export type ChartPointReason = "item-press" | "list-navigation" | "escape-key";

/** One point as the slider and an agent read it. */
type ChartPoint = {
  /** The point's name, such as its date. */
  title: string;
  /** The point's values as one sentence, read when it's selected. */
  text: string;
};

type ChartScrubberOptions = {
  /** The selected point's index, or null with none selected. */
  value?: number | null;
  onValueChange?: (
    value: number | null,
    details: ChangeDetails<ChartPointReason>,
  ) => void;
  points?: ChartPoint[];
};

type Item = { value: number; label: string; title: string };

const itemsOf = (points: ChartPoint[] = []): Item[] =>
  points.map((point, value) => ({
    value,
    label: point.text,
    title: point.title,
  }));

/**
 * The index of the point a step names: its index, its whole text, or its
 * title. Throws with what the chart has when nothing matches.
 */
export function pointIndex(items: Item[], point: unknown) {
  if (typeof point === "number") {
    if (Number.isInteger(point) && point >= 0 && point < items.length)
      return point;
  } else if (typeof point === "string") {
    const text = point.trim();
    // The bridge passes an item's value, its index, as text.
    if (/^\d+$/.test(text) && Number(text) < items.length) return Number(text);
    const found = items.filter(
      (item) => item.label === text || item.title === text,
    );
    if (found.length === 1 && found[0]) return found[0].value;
    if (found.length > 1)
      throw new Error(
        `${found.length} points are named "${text}". Name one by its index: ${found.map((item) => item.value).join(", ")}.`,
      );
  }
  throw new Error(
    items.length
      ? `No point ${JSON.stringify(point)}. Name a point by its index, from 0 to ${items.length - 1}, or by its title, such as "${items[0]?.title}".`
      : "The chart has no points.",
  );
}

/**
 * A chart's point selector: a slider whose value is the selected point.
 * The arrow keys, Home and End move between points and Escape clears the
 * selection. An agent selects a point by its index, text or title, and
 * reads every point as the slider's items.
 */
export const chartScrubber = definePrimitive({
  name: "chart-scrubber",
  options: {
    value: "value",
    onValueChange: "callback",
    points: "value",
  },
  controlled: ["value"],
  state: (options: ChartScrubberOptions) => ({
    value: options.value ?? null,
    items: itemsOf(options.points),
  }),
  sync: (options) => ({
    ...(options.value === undefined ? {} : { value: options.value }),
    items: itemsOf(options.points),
  }),
  api: (context) => {
    const change = createChange(context);
    const set = (
      value: number | null,
      reason: ChartPointReason,
      event?: Event,
    ) => change("value", value, { reason, event });
    return {
      /** Every point, as the agent's items. */
      points: () => context.store.get().items,
      /** Selects a point by its index, its text or its title. */
      select: (point: number | string, event?: Event) =>
        set(pointIndex(context.store.get().items, point), "item-press", event),
      /** Clears the selection, which hides the point's card. */
      clear: (event?: Event) => set(null, "escape-key", event),
      keydown(event: KeyboardEvent) {
        const { value, items } = context.store.get();
        const next = keySelection(event.key, value, items.length);
        if (next === undefined) return;
        event.preventDefault();
        set(next, next === null ? "escape-key" : "list-navigation", event);
      },
    };
  },
  slots: (slot) => ({
    root: slot({
      role: "slider",
      focus: "tab-stop",
      keys: [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
        "Escape",
      ],
      attrs: (state) => {
        const point =
          state.value === null ? undefined : state.items[state.value];
        return {
          tabindex: "0",
          "aria-valuemin": "0",
          "aria-valuemax": String(state.items.length),
          "aria-valuenow": String((state.value ?? -1) + 1),
          "aria-valuetext": point?.label ?? "No point selected",
        };
      },
      on: {
        keydown: (event, { api }) => api.keydown(event as KeyboardEvent),
      },
    }),
  }),
  // Not closed: a step that names a point by its title reaches `select`,
  // which knows titles as well as the points' text.
  agent: { actions: ["select", "clear"], items: (api) => api.points() },
});
