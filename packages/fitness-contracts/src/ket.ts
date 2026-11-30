export type KetExpression =
  "default" | "nudge" | "focus" | "rest" | "wink" | "celebrate";

export const workoutCompletedTitle = "Workout completed";

/** The expression for the same plan state in Your week and the Today widget. */
export function dayKet(
  state: "planned" | "inProgress" | "rest" | "done" | "missed",
): KetExpression {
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

/** Ket watches the workout timer without replacing its status or countdown. */
export function timerKet(resting: boolean, ended: boolean): KetExpression {
  if (ended) return "wink";
  return resting ? "rest" : "focus";
}
