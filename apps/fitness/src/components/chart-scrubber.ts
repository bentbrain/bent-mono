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
  /**
   * Runs for each key that moves the selection and each agent selection,
   * even when the point stays the same, before the value changes.
   */
  onPick?: () => void;
  /** How many points the chart has. */
  count?: number;
  /** Describes one point, for an agent's items and steps. */
  point?: (index: number) => ChartPoint;
  /** What the slider reads for the selected point. */
  text?: string;
};

type Item = { value: number; label: string; title: string };

/**
 * The index of the point a step names: its index, its whole text, or its
 * title. `items` lists the points, and is only built for names that aren't
 * an index. Throws with what the chart has when nothing matches.
 */
export function pointIndex(count: number, items: () => Item[], point: unknown) {
  const index =
    typeof point === "number"
      ? point
      : typeof point === "string" && /^\d+$/.test(point.trim())
        ? // The bridge passes an item's value, its index, as text.
          Number(point.trim())
        : null;
  if (index !== null && Number.isInteger(index) && index >= 0 && index < count)
    return index;
  const all = count ? items() : [];
  if (typeof point === "string" && index === null) {
    const text = point.trim();
    const found = all.filter(
      (item) => item.label === text || item.title === text,
    );
    if (found.length === 1 && found[0]) return found[0].value;
    if (found.length > 1)
      throw new Error(
        `${found.length} points are named "${text}". Name one by its index: ${found.map((item) => item.value).join(", ")}.`,
      );
  }
  throw new Error(
    all.length
      ? `No point ${JSON.stringify(point)}. Name a point by its index, from 0 to ${all.length - 1}, or by its title, such as "${all[0]?.title}".`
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
    onPick: "callback",
    count: "number",
    point: "value",
    text: "string",
  },
  controlled: ["value"],
  state: (options: ChartScrubberOptions) => ({
    value: options.value ?? null,
    count: options.count ?? 0,
    text: options.text ?? "",
  }),
  sync: (options) => ({
    ...(options.value === undefined ? {} : { value: options.value }),
    count: options.count ?? 0,
    text: options.text ?? "",
  }),
  api: (context) => {
    const change = createChange(context);
    const set = (
      value: number | null,
      reason: ChartPointReason,
      event?: Event,
    ) => {
      context.options().onPick?.();
      return change("value", value, { reason, event });
    };
    const describe = (index: number) =>
      context.options().point?.(index) ?? { title: "", text: "" };
    const points = (): Item[] =>
      Array.from({ length: context.store.get().count }, (_, value) => {
        const { title, text } = describe(value);
        return { value, label: text, title };
      });
    return {
      /** Every point, as the agent's items. */
      points,
      /** Selects a point by its index, its text or its title. */
      select: (point: number | string, event?: Event) =>
        set(
          pointIndex(context.store.get().count, points, point),
          "item-press",
          event,
        ),
      /** Clears the selection, which hides the point's card. */
      clear: (event?: Event) => set(null, "escape-key", event),
      keydown(event: Event) {
        if (!(event instanceof KeyboardEvent)) return;
        const { value, count } = context.store.get();
        const next = keySelection(event.key, value, count);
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
      attrs: (state) => ({
        tabindex: "0",
        "aria-valuemin": "0",
        "aria-valuemax": String(state.count),
        "aria-valuenow": String((state.value ?? -1) + 1),
        "aria-valuetext":
          state.value === null ? "No point selected" : state.text,
      }),
      on: {
        keydown: (event, { api }) => api.keydown(event),
      },
    }),
  }),
  // Not closed: a step that names a point by its title reaches `select`,
  // which knows titles as well as the points' text.
  agent: { actions: ["select", "clear"], items: (api) => api.points() },
});
