export type PebbleExpression =
  "default" | "nudge" | "focus" | "rest" | "wink" | "celebrate";

export const workoutCompletedTitle = "Workout completed";

/** The expression for the same plan state on the day card and Today widget. */
export function dayPebble(
  state: "planned" | "inProgress" | "rest" | "done" | "missed",
): PebbleExpression {
  switch (state) {
    case "planned":
      return "nudge";
    case "inProgress":
      return "focus";
    case "rest":
      return "rest";
    case "done":
      return "celebrate";
    case "missed":
      return "default";
  }
}

/** Pebble watches the workout timer without replacing its status or countdown. */
export function timerPebble(
  resting: boolean,
  ended: boolean,
): PebbleExpression {
  if (ended) return "wink";
  return resting ? "rest" : "focus";
}
