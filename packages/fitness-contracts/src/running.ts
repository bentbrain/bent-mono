import { z } from "zod";

export const runningContract = 6;
/** Records contract 9 adds `watchSpeech` to settings. */
export const watchSpeechContract = 9;

/**
 * Whether Apple Watch speaks a run cue that iPhone can't play through
 * headphones or Bluetooth audio. Settings without the choice speak on Apple Watch.
 */
export function speaksOnWatch(settings: { watchSpeech?: boolean }) {
  return settings.watchSpeech !== false;
}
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

export function runStepTarget(step: RunStep) {
  return step.metric === "distance"
    ? step.target < 1000
      ? `${step.target} m`
      : `${step.target / 1000} km`
    : step.target % 60 === 0
      ? `${step.target / 60} min`
      : `${step.target} sec`;
}

export function runStepPace(step: RunStep) {
  return step.pace
    ? `${runPace(step.pace.fast)}–${runPace(step.pace.slow)} /km`
    : undefined;
}

export function runStepDetail(step: RunStep) {
  const target = runStepTarget(step);
  const pace = runStepPace(step);
  return pace ? `${target} · ${pace}` : target;
}

function roundMetric(value: number) {
  return Number(value.toFixed(2));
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
  cues: "Run cues",
  watchSpeech: "Speak cues on Apple Watch",
  watchSpeechHelp:
    "iPhone plays cues through headphones or other Bluetooth audio. When it can't, Apple Watch speaks them. Turn this off to keep Apple Watch silent: Apple Watch taps, and iPhone speaks each cue through its speaker, headphones or Bluetooth audio while it is in reach.",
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
  const distanceGoalMetres = distanceMetres(km);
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

export const runEffortZones = [
  "warmup",
  "recovery",
  "easy",
  "tempo",
  "fast",
  "other",
] as const;
export type RunEffortZone = (typeof runEffortZones)[number];

export const runZoneLabels: Record<RunEffortZone, string> = {
  warmup: "Warm up / cool down",
  recovery: "Recovery",
  easy: "Easy",
  tempo: "Tempo",
  fast: "Fast",
  other: "Run",
};

const zoneIntensity: Record<RunEffortZone, number> = {
  warmup: 0,
  recovery: 1,
  easy: 2,
  other: 2,
  tempo: 3,
  fast: 4,
};

function stepMidPace(step: RunStep) {
  return step.pace ? (step.pace.fast + step.pace.slow) / 2 : undefined;
}

const warmupPattern = /\b(warm[\s-]*up|cool[\s-]*down|warmup|cooldown)\b/i;
const recoveryPattern =
  /\b(recover(?:y)?|rest|walk(?:ing)?|float|stand(?:ing)?)\b/i;
const fastPattern =
  /\b(fast|hard|sprint|interval|repeat|rep|vo2|stride|surge|5k|3k|1500|race|all[\s-]*out|kick|speed|peak|max)\b/i;
const tempoPattern =
  /\b(tempo|threshold|steady|cruise|marathon|10k|hm|half|moderate|progression|finish|lactate)\b/i;
const easyPattern =
  /\b(easy|aerobic|base|conversational|relaxed|light|long|endurance)\b/i;
const jogPattern = /\bjog(?:ging)?\b/i;

function classifyRunStepZone(
  step: RunStep,
  allSteps: readonly RunStep[],
): RunEffortZone {
  const name = step.name;
  if (warmupPattern.test(name)) return "warmup";
  if (recoveryPattern.test(name)) return "recovery";
  if (fastPattern.test(name)) return "fast";
  if (tempoPattern.test(name)) return "tempo";
  if (easyPattern.test(name)) return "easy";
  if (jogPattern.test(name)) {
    const hasFaster = allSteps.some(
      (other) =>
        other !== step &&
        (fastPattern.test(other.name) || tempoPattern.test(other.name)),
    );
    return hasFaster ? "recovery" : "easy";
  }
  const mid = stepMidPace(step);
  if (mid !== undefined) {
    const paces = allSteps
      .map(stepMidPace)
      .filter((value): value is number => value !== undefined);
    const fastest = paces.length ? Math.min(...paces) : mid;
    const slowest = paces.length ? Math.max(...paces) : mid;
    if (slowest - fastest >= 35) {
      const ratio = (mid - fastest) / (slowest - fastest);
      if (ratio <= 0.22) return "fast";
      if (ratio <= 0.52) return "tempo";
      if (ratio <= 0.82) return "easy";
      return "recovery";
    }
    if (mid <= 275) return "fast";
    if (mid <= 325) return "tempo";
    if (mid <= 395) return "easy";
    return "recovery";
  }
  return "other";
}

/**
 * Metres in a typed kilometre distance with up to three decimal places.
 * A comma works as the decimal mark, as decimal keypads type it.
 */
function distanceMetres(km: string) {
  const value = km.replace(",", ".");
  return /^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/.test(value)
    ? Math.round(Number(value) * 1000)
    : undefined;
}

function sameRunStep(a: RunStep, b: RunStep) {
  return (
    a.name === b.name &&
    a.metric === b.metric &&
    a.target === b.target &&
    a.pace?.fast === b.pace?.fast &&
    a.pace?.slow === b.pace?.slow
  );
}

export type RunTimelineSegment = {
  index: number;
  step: RunStep;
  zone: RunEffortZone;
  fraction: number;
  detail: string;
  targetText: string;
  paceText?: string;
  startSeconds?: number;
  endSeconds?: number;
  repeatLabel?: string;
  groupIndex: number;
};

export type RunStepGroup = {
  index: number;
  repeats: number;
  steps: {
    step: RunStep;
    zone: RunEffortZone;
    detail: string;
    targetText: string;
    paceText?: string;
  }[];
  stepIndices: number[];
  summary: string;
};

export type RunTimeline = {
  segments: RunTimelineSegment[];
  groups: RunStepGroup[];
  formula: string;
  distanceMetres?: number;
  estimatedDistanceMetres?: number;
  rawEstimatedDistanceMetres?: number;
  exactSeconds?: number;
  estimatedSeconds?: number;
  rawEstimatedSeconds?: number;
  zones: RunEffortZone[];
  peakZone: RunEffortZone;
};

export function formatRunClock(seconds: number) {
  const rounded = Math.max(0, Math.round(seconds));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function formatRunDuration(seconds: number, approximate = false) {
  const rounded = Math.max(1, Math.round(seconds));
  if (rounded < 60) return `${rounded} sec`;
  if (!approximate) {
    const hours = Math.floor(rounded / 3600);
    const mins = Math.floor((rounded % 3600) / 60);
    const secs = rounded % 60;
    const parts: string[] = [];
    if (hours) parts.push(`${hours} h`);
    if (mins) parts.push(`${mins} min`);
    if (secs) parts.push(`${secs} sec`);
    return parts.join(" ");
  }
  const mins = Math.round(rounded / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatRunSummaryStats(timeline: RunTimeline) {
  const parts: string[] = [];
  if (timeline.distanceMetres !== undefined) {
    parts.push(
      timeline.distanceMetres < 1000
        ? `${timeline.distanceMetres} m`
        : `${timeline.distanceMetres / 1000} km`,
    );
  } else if (timeline.estimatedDistanceMetres !== undefined) {
    parts.push(
      timeline.estimatedDistanceMetres < 1000
        ? `~${Math.max(1, Math.round(timeline.estimatedDistanceMetres))} m`
        : `~${roundMetric(timeline.estimatedDistanceMetres / 1000)} km`,
    );
  }
  if (timeline.exactSeconds !== undefined) {
    parts.push(formatRunDuration(timeline.exactSeconds, false));
  } else if (timeline.estimatedSeconds !== undefined) {
    parts.push(`~${formatRunDuration(timeline.estimatedSeconds, true)}`);
  }
  return parts.join(" · ");
}

function shortStepLabel(step: RunStep) {
  return `${step.name} ${runStepTarget(step)}`;
}

type CompressedBlock = {
  repeats: number;
  pattern: RunStep[];
  indices: number[];
  trailingRecovery?: boolean;
  /** Repeat labels indexed by step index. */
  labels: Map<number, string>;
  summary: string;
};

function compressRunSteps(steps: readonly RunStep[]): CompressedBlock[] {
  const blocks: CompressedBlock[] = [];
  let i = 0;
  while (i < steps.length) {
    let matched: CompressedBlock | null = null;
    for (let len = 1; len <= 3; len++) {
      const pattern = steps.slice(i, i + len);
      if (pattern.length < len) continue;
      let count = 1;
      while (
        i + (count + 1) * len <= steps.length &&
        pattern.every((item, offset) =>
          sameRunStep(item, steps[i + count * len + offset]!),
        )
      ) {
        count++;
      }

      // Common interval pattern: N × A separated by (N - 1) × B (no trailing B),
      // including N = 2 (A → B → A) unless A is easier than B. An easier A
      // around a harder B is a warm-up, main block and cool-down.
      const trailingPrimary =
        len === 2 &&
        !sameRunStep(pattern[0]!, pattern[1]!) &&
        i + count * 2 < steps.length &&
        sameRunStep(pattern[0]!, steps[i + count * 2]!) &&
        (count > 1 ||
          zoneIntensity[classifyRunStepZone(pattern[0]!, steps)] >=
            zoneIntensity[classifyRunStepZone(pattern[1]!, steps)]);
      if (trailingPrimary) {
        const totalReps = count + 1;
        const consumed = count * 2 + 1;
        const indices = Array.from({ length: consumed }, (_, k) => i + k);
        const labels = new Map<number, string>();
        for (let r = 0; r < totalReps; r++) {
          labels.set(i + r * 2, `Rep ${r + 1} of ${totalReps}`);
          if (r < count) {
            labels.set(i + r * 2 + 1, `After rep ${r + 1}`);
          }
        }
        const a = pattern[0]!;
        const b = pattern[1]!;
        matched = {
          repeats: totalReps,
          pattern,
          indices,
          trailingRecovery: false,
          labels,
          summary: `${totalReps} × ${shortStepLabel(a)} (${shortStepLabel(b)} between)`,
        };
        break;
      }

      if (count < 2) continue;

      const consumed = count * len;
      const indices = Array.from({ length: consumed }, (_, k) => i + k);
      const labels = new Map<number, string>();
      for (let r = 0; r < count; r++) {
        for (let offset = 0; offset < len; offset++) {
          labels.set(
            i + r * len + offset,
            offset === 0 ? `Rep ${r + 1} of ${count}` : `After rep ${r + 1}`,
          );
        }
      }
      const summary =
        len === 1
          ? `${count} × ${shortStepLabel(pattern[0]!)}`
          : `${count} × (${pattern.map(shortStepLabel).join(" / ")})`;
      matched = {
        repeats: count,
        pattern,
        indices,
        trailingRecovery: true,
        labels,
        summary,
      };
      break;
    }

    if (matched) {
      blocks.push(matched);
      i += matched.indices.length;
    } else {
      const step = steps[i]!;
      blocks.push({
        repeats: 1,
        pattern: [step],
        indices: [i],
        labels: new Map(),
        summary: shortStepLabel(step),
      });
      i++;
    }
  }
  return blocks;
}

const defaultFallbackPaceSecPerKm = 360;

export function runTimeline(run: StructuredRun): RunTimeline {
  const steps = run.steps;
  const zonesByIndex = steps.map((step) => classifyRunStepZone(step, steps));
  const allTime = steps.every((step) => step.metric === "time");
  const allDistance = steps.every((step) => step.metric === "distance");
  const paced = steps
    .map(stepMidPace)
    .filter((value): value is number => value !== undefined)
    .sort((a, b) => a - b);
  const fallbackPace = paced.length
    ? paced[Math.floor(paced.length / 2)]!
    : defaultFallbackPaceSecPerKm;

  const canEstimateTime =
    allTime ||
    steps.every((step) => step.metric === "time" || step.pace !== undefined);

  const rawSeconds = steps.map((step) => {
    if (step.metric === "time") return step.target;
    const pace = stepMidPace(step) ?? fallbackPace;
    return (step.target / 1000) * pace;
  });

  const weights = steps.map((step, index) => {
    if (allTime) return step.target;
    if (allDistance && !canEstimateTime) return step.target;
    return Math.max(0.01, rawSeconds[index]!);
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;

  const exactSeconds = allTime
    ? steps.reduce((sum, step) => sum + step.target, 0)
    : undefined;
  const rawEstimatedSeconds = canEstimateTime
    ? rawSeconds.reduce((sum, s) => sum + s, 0)
    : undefined;
  const estimatedSeconds =
    rawEstimatedSeconds !== undefined
      ? Math.max(1, Math.round(rawEstimatedSeconds))
      : undefined;

  const distanceMetres = runDistanceGoal(run);
  const canEstimateDistance =
    distanceMetres === undefined &&
    steps.every(
      (step) => step.metric === "distance" || step.pace !== undefined,
    );
  const rawEstimatedDistanceMetres = canEstimateDistance
    ? steps.reduce((sum, step) => {
        if (step.metric === "distance") return sum + step.target;
        const pace = stepMidPace(step)!;
        return sum + (step.target / pace) * 1000;
      }, 0)
    : undefined;
  const estimatedDistanceMetres =
    rawEstimatedDistanceMetres !== undefined
      ? Math.round(rawEstimatedDistanceMetres)
      : undefined;

  const blocks = compressRunSteps(steps);
  const groupForStep = new Map<number, number>();
  const repeatLabelForStep = new Map<number, string>();
  const groups: RunStepGroup[] = blocks.map((block, groupIndex) => {
    for (const stepIndex of block.indices) {
      groupForStep.set(stepIndex, groupIndex);
    }
    for (const [stepIndex, label] of block.labels) {
      repeatLabelForStep.set(stepIndex, label);
    }
    return {
      index: groupIndex,
      repeats: block.repeats,
      steps: block.pattern.map((step, offset) => ({
        step,
        zone: zonesByIndex[block.indices[offset]!]!,
        detail: runStepDetail(step),
        targetText: runStepTarget(step),
        paceText: runStepPace(step),
      })),
      stepIndices: block.indices,
      summary: block.summary,
    };
  });

  let elapsed = 0;
  const segments: RunTimelineSegment[] = steps.map((step, index) => {
    const weight = weights[index]!;
    const stepSeconds = rawSeconds[index]!;
    const startSeconds = canEstimateTime ? Math.round(elapsed) : undefined;
    elapsed += stepSeconds;
    const endSeconds = canEstimateTime ? Math.round(elapsed) : undefined;
    return {
      index,
      step,
      zone: zonesByIndex[index]!,
      fraction: weight / totalWeight,
      detail: runStepDetail(step),
      targetText: runStepTarget(step),
      paceText: runStepPace(step),
      startSeconds,
      endSeconds,
      repeatLabel: repeatLabelForStep.get(index),
      groupIndex: groupForStep.get(index) ?? 0,
    };
  });

  const zones: RunEffortZone[] = [];
  for (const zone of runEffortZones) {
    if (zonesByIndex.includes(zone)) zones.push(zone);
  }
  const peakZone = zonesByIndex.reduce<RunEffortZone>(
    (best, current) =>
      zoneIntensity[current] > zoneIntensity[best] ? current : best,
    zonesByIndex[0] ?? "other",
  );

  return {
    segments,
    groups,
    formula: groups.map((group) => group.summary).join(" → "),
    distanceMetres,
    estimatedDistanceMetres,
    rawEstimatedDistanceMetres,
    exactSeconds,
    estimatedSeconds,
    rawEstimatedSeconds,
    zones,
    peakZone,
  };
}

/**
 * Builds a live preview timeline from draft editor inputs, including every
 * step that currently parses cleanly even while another step is mid-edit.
 */
export function runTimelineFromDraft(
  name: string,
  drafts: readonly RunStepDraft[],
  distance = "",
): { timeline: RunTimeline; stepMap: number[] } | null {
  const valid: RunStep[] = [];
  const stepMap: number[] = [];
  for (const [index, draft] of drafts.entries()) {
    const targetNum = /^\d+$/.test(draft.target.trim())
      ? Number(draft.target)
      : NaN;
    const hasPace = Boolean(draft.fast.trim() || draft.slow.trim());
    const result = runStepSchema.safeParse({
      name: draft.name.trim() || `Step ${index + 1}`,
      metric: draft.metric,
      target: targetNum,
      pace: hasPace
        ? { fast: paceSeconds(draft.fast), slow: paceSeconds(draft.slow) }
        : undefined,
    });
    if (result.success) {
      valid.push(result.data);
      stepMap.push(index);
    }
  }
  if (!valid.length) return null;
  const parsedDist = distanceMetres(distance.trim());
  const distanceGoalMetres =
    parsedDist !== undefined && parsedDist > 0 && parsedDist <= 500000
      ? parsedDist
      : undefined;
  return {
    timeline: runTimeline({
      name: name.trim() || "Run",
      steps: valid,
      ...(distanceGoalMetres === undefined ? {} : { distanceGoalMetres }),
    }),
    stepMap,
  };
}
