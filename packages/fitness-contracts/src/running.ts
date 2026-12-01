import { z } from "zod";

export const runningContract = 6;
export const maximumRunSteps = 40;

export const runStepSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((name) => !name.includes("\0"), "Enter a step name.")
      .describe("Spoken step name, e.g. Warm up, Fast, Jog recovery"),
    metric: z.enum(["time", "distance"]),
    target: z
      .number()
      .int()
      .positive()
      .max(50000)
      .describe("Seconds for time, metres for distance"),
    pace: z
      .object({
        fast: z.number().int().min(60).max(1800),
        slow: z.number().int().min(60).max(1800),
      })
      .strict()
      .optional()
      .describe("Optional target pace range, in seconds per kilometre"),
  })
  .strict()
  .refine(
    (step) => step.metric !== "time" || step.target <= 14400,
    "A timed step can last up to four hours.",
  )
  .refine(
    (step) => !step.pace || step.pace.fast <= step.pace.slow,
    "Enter the faster pace first.",
  );

export const structuredRunSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .refine((name) => !name.includes("\0"), "Enter a run name."),
    distanceGoalMetres: z
      .number()
      .int()
      .positive()
      .max(500000)
      .optional()
      .describe(
        "Planned total distance in metres for halfway coaching. Distance-only runs can use the sum of their steps.",
      ),
    steps: z
      .array(runStepSchema)
      .min(1)
      .max(maximumRunSteps)
      .describe("Steps in execution order, including each repeat"),
  })
  .strict();

export const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;
export const weeklyRunsSchema = z.partialRecord(
  z.enum(weekdays),
  structuredRunSchema,
);
export const datedRunsSchema = z
  .record(z.iso.date(), structuredRunSchema)
  .refine(
    (runs) => Object.keys(runs).length <= 180,
    "Schedule up to 180 dated runs.",
  );

export type RunStep = z.infer<typeof runStepSchema>;
export type StructuredRun = z.infer<typeof structuredRunSchema>;

export function runWeekday(date: string) {
  return weekdays[(new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7];
}

export function runPace(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function runStepDetail(step: RunStep) {
  const target =
    step.metric === "distance"
      ? step.target < 1000
        ? `${step.target} m`
        : `${step.target / 1000} km`
      : step.target % 60 === 0
        ? `${step.target / 60} min`
        : `${step.target} sec`;
  return step.pace
    ? `${target} · ${runPace(step.pace.fast)}–${runPace(step.pace.slow)} /km`
    : target;
}

export function runDistanceGoal(run: StructuredRun) {
  if (run.distanceGoalMetres !== undefined) return run.distanceGoalMetres;
  if (!run.steps.length || run.steps.some((step) => step.metric !== "distance"))
    return undefined;
  return run.steps.reduce((metres, step) => metres + step.target, 0);
}

export const runStepCount = (run: StructuredRun) =>
  `${run.steps.length} run ${run.steps.length === 1 ? "step" : "steps"}`;

export const runCopy = {
  easy: "Keep a conversational pace. You should be able to talk in sentences.",
  steps: "Run steps",
  edit: "Edit run plan",
  schedule: "Plan a run",
  name: "Run name",
  distance: "Run distance · km",
  distanceHelp:
    "Optional. Sets the halfway cue. Fitness adds up the steps for distance-only runs.",
  stepName: "Step name",
  stepTarget: "End step after",
  seconds: "Seconds",
  metres: "Metres",
  fasterPace: "Faster pace · min/km",
  slowerPace: "Slower pace · min/km",
  optionalPace: "Pace is optional. Enter both bounds as min:ss.",
  add: "Add step",
  duplicate: "Duplicate step",
  up: "Move step up",
  down: "Move step down",
  remove: "Remove step",
  frequency: "Repeat",
  once: "This date",
  weekly: (weekday: string | undefined) =>
    weekday ? `Every ${weekday}` : "Every week",
  stepsHelp: "To add run steps, open a run day in Week.",
  save: "Save run plan",
  clear: "Remove weekly run steps",
  reset: "Use repeating week",
  conflict:
    "Your plan changed. Close the editor and reopen it to use the saved plan.",
  failed:
    "The run plan could not be queued. Check the sync message and try again.",
  blocked:
    "Choose today or a future day without a started workout or recorded run.",
  strength: "Move the strength session before scheduling a run on this date.",
  weeklyStrength: "Choose a run or rest day in Repeating week.",
};

export type RunStepDraft = {
  id: string;
  name: string;
  metric: RunStep["metric"];
  target: string;
  fast: string;
  slow: string;
};

export function runDraft(run?: StructuredRun) {
  const steps: RunStepDraft[] = run?.steps.map((step) => ({
    id: crypto.randomUUID(),
    name: step.name,
    metric: step.metric,
    target: String(step.target),
    fast: step.pace ? runPace(step.pace.fast) : "",
    slow: step.pace ? runPace(step.pace.slow) : "",
  })) ?? [blankRunStep()];
  return {
    name: run?.name ?? "",
    distance:
      run?.distanceGoalMetres === undefined
        ? ""
        : String(run.distanceGoalMetres / 1000),
    steps,
  };
}

export function blankRunStep(): RunStepDraft {
  return {
    id: crypto.randomUUID(),
    name: "",
    metric: "time",
    target: "",
    fast: "",
    slow: "",
  };
}

function paceSeconds(text: string) {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

export function parseRunPlan(
  name: string,
  steps: RunStepDraft[],
  distance = "",
) {
  if (!name.trim()) return { error: "Enter a run name." };
  const parsed: RunStep[] = [];
  for (const [index, { name, metric, target, fast, slow }] of steps.entries()) {
    const result = runStepSchema.safeParse({
      name,
      metric,
      target: /^\d+$/.test(target.trim()) ? Number(target) : NaN,
      pace:
        fast.trim() || slow.trim()
          ? { fast: paceSeconds(fast), slow: paceSeconds(slow) }
          : undefined,
    });
    if (!result.success)
      return {
        error: `Check step ${index + 1}. Enter a name and a positive whole-number target. For pace, enter both bounds as min:ss, faster first.`,
      };
    parsed.push(result.data);
  }
  const km = distance.trim();
  const distanceGoalMetres =
    km && /^\d+(?:\.\d{1,3})?$/.test(km)
      ? Math.round(Number(km) * 1000)
      : undefined;
  if (
    km &&
    !structuredRunSchema.shape.distanceGoalMetres
      .unwrap()
      .safeParse(distanceGoalMetres).success
  )
    return {
      error:
        "Enter a run distance from 0.001 to 500 km, with up to three decimal places.",
    };
  const result = structuredRunSchema.safeParse({
    name,
    steps: parsed,
    ...(distanceGoalMetres === undefined ? {} : { distanceGoalMetres }),
  });
  return result.success
    ? { run: result.data }
    : { error: "Enter a run name and 1 to 40 steps." };
}

export function moveRunStep(
  steps: RunStepDraft[],
  index: number,
  offset: -1 | 1,
) {
  const next = [...steps];
  const first = steps[index];
  const second = steps[index + offset];
  if (first && second) {
    next[index] = second;
    next[index + offset] = first;
  }
  return next;
}

export function duplicateRunStep(steps: RunStepDraft[], index: number) {
  const step = steps[index];
  if (!step || steps.length >= maximumRunSteps) return steps;
  return [
    ...steps.slice(0, index + 1),
    { ...step, id: crypto.randomUUID() },
    ...steps.slice(index + 1),
  ];
}
