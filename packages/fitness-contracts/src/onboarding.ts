import { defaultSettings, localDate, settingsSchema } from "./domain";
import type { Settings } from "./domain";

export const setupCopy = {
  title: "Set up your training week",
  profile: "Your profile",
  goal: "Goal",
  units: "Display units",
  starter: "Starter plan",
  starterDescription:
    "Start with a beginner dumbbell plan. You can change your training days, routines and food targets any time.",
  save: "Set up my plan",
  assistant: "Set up with an assistant",
  assistantDescription:
    "Use an assistant you choose to plan around your goal, experience, schedule and equipment. Review its proposal in Fitness before it changes your plan.",
  sync: "Your profile needs to sync before your assistant can read it.",
  goalError: "Enter a goal of up to 160 characters.",
};

export const displayUnits: { value: Settings["units"]; label: string }[] = [
  { value: "kg", label: "Kilograms" },
  { value: "lb", label: "Pounds" },
];

/** Build a first plan from the person's profile and their device timezone. */
export function firstPlan(
  timezone: string,
  goal: string,
  units: Settings["units"],
) {
  const parsed = settingsSchema.shape.goal.safeParse(goal.trim());
  if (!parsed.success) return null;
  return {
    ...defaultSettings(localDate(timezone), timezone),
    goal: parsed.data,
    units,
  };
}

/** The starting plan in the words onboarding uses. */
export function planSummary(plan: Settings) {
  const strength = plan.schedule.filter((day) => day === "strength").length;
  const runs = plan.schedule.filter((day) => day === "run").length;
  return {
    strength: `${strength} days · ${plan.routines.map((routine) => routine.name).join(" and ")} take turns`,
    runs: `${runs} easy runs`,
    food: `${plan.calories} kcal · ${plan.protein} g protein`,
    introduction: `The first ${plan.introductionWeeks} weeks use up to two sets per exercise. Start light and learn the movements before increasing the load.`,
  };
}
