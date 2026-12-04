/**
 * The Fitness app API under `/api/app`, used by the bent Fitness iPhone app
 * with OAuth access tokens issued to its own client.
 */
import { z } from "zod";
import { runningContract, watchSpeechContract } from "./running";
import {
  mealDetailsContract,
  multipleSessionsContract,
  nutrients,
  recordSchema,
} from "./domain";
import type { Entity, Exercise, Routine } from "./domain";

/**
 * The `/api/app` contract a client understands, sent in the
 * `X-Fitness-Contract` header. Builds without the header count as 1.
 *
 * - 1: the original settings, routines and records. Weights are per dumbbell.
 * - 2: carbs, fat and fibre on meals and saved meals, and the nutrients
 *   settings track.
 * - 3: load types on exercises outside the catalogue and the planning profile
 *   in settings.
 * - 4: exercises an assistant writes for the account (`customExercises` in
 *   settings), with their written guides, and `exerciseLinks` from those
 *   the owner switched to a catalogue entry.
 * - 5: twenty more catalogue exercises for barbells, machines, cables and
 *   bodyweight, and guides without an illustration, which show their
 *   written steps and tutorial video.
 * - 6: structured runs in the repeating week and on specific dates.
 * - 7: additional planned sessions on a date and their linked results.
 * - 8: nutrition provenance and saved meal serving weights.
 * - 9: whether Apple Watch speaks run cues (`watchSpeech` in settings).
 *
 * A build declares a contract only once its screens show and keep every
 * field it adds, since Fitness serves those records to any build that
 * declares it. A build declaring a contract declares everything earlier
 * ones add.
 */
export const appContract = 9;
export const appContractHeader = "X-Fitness-Contract";
/** The contract a request declares, or 1 when it names none or an invalid one. */
export function requestContract(value: string | null) {
  const contract = Number(value);
  return value !== null && Number.isSafeInteger(contract) && contract > 0
    ? contract
    : 1;
}

/** Settings fields that contract 3 added. */
const contractThreeSettings = [
  "experience",
  "sessionMinutes",
  "limitations",
  "availableEquipment",
  "kettlebellsKg",
  "incrementsKg",
] as const;
/**
 * Catalogue exercises each contract added. Builds before it don't know
 * them, so they'd record their weights as one dumbbell and show no guide.
 */
const addedExercises: Record<number, readonly string[]> = {
  5: [
    "barbell-back-squat",
    "barbell-bench-press",
    "barbell-deadlift",
    "barbell-romanian-deadlift",
    "pull-up",
    "dip",
    "lat-pulldown",
    "triceps-pushdown",
    "barbell-overhead-press",
    "barbell-bent-over-row",
    "barbell-hip-thrust",
    "leg-press",
    "leg-extension",
    "lying-leg-curl",
    "machine-chest-press",
    "machine-shoulder-press",
    "seated-cable-row",
    "face-pull",
    "cable-fly",
    "pallof-press",
  ],
};
const exerciseContracts = new Map(
  Object.entries(addedExercises).flatMap(([contract, ids]) =>
    ids.map((id) => [id, Number(contract)] as const),
  ),
);
/** The oldest contract whose builds know catalogue exercise `id`. */
export function exerciseContract(id: string) {
  return exerciseContracts.get(id) ?? 1;
}
/**
 * What an exercise guide says about adding exercise `id` to a routine
 * while Fitness stores records up to `contract`. An exercise a newer
 * contract added can't go in a routine until Fitness stores that
 * contract, so its guide says it isn't available in routines yet instead of
 * pointing to Repeating week.
 */
export function routineAddition(id: string, contract: number) {
  return exerciseContract(id) <= contract
    ? { addable: true, text: "Add it to a routine from Repeating week." }
    : {
        addable: false,
        text: "This exercise isn't available in routines yet.",
      };
}
/**
 * The exercises a build can save while Fitness stores records up to
 * `contract` (`AppRecords.contract`). Saves of the others would be refused
 * until Fitness serves the contract that added them.
 */
export function storedExercises<T extends { id: string }>(
  items: readonly T[],
  contract: number,
): T[] {
  return items.filter((item) => exerciseContract(item.id) <= contract);
}
const routineIds = (routine: Routine | null | undefined) =>
  routine?.exercises.map((exercise) => exercise.id) ?? [];
const hasLoad = (exercise: Exercise) => exercise.load !== undefined;
const routineHasLoad = (routine: Routine | null | undefined) =>
  routine?.exercises.some(hasLoad) ?? false;
/** The oldest contract that can read `data`. */
export function requiredContract(data: Entity): number {
  return Math.max(
    dataContract(data),
    ...exerciseIds(data).map(exerciseContract),
  );
}
/** Every exercise id `data` refers to. */
function exerciseIds(data: Entity): string[] {
  if (data.kind === "settings")
    return [
      ...data.routines.flatMap(routineIds),
      ...Object.values(data.dayPlans ?? {}).flatMap((plan) =>
        routineIds(plan.routine),
      ),
      ...Object.values(data.exerciseLinks ?? {}),
    ];
  const workout =
    data.kind === "workout"
      ? data
      : data.kind === "workoutCorrection"
        ? data.replacement
        : null;
  return workout?.exercises.map((item) => item.prescription.id) ?? [];
}
/** The oldest contract that reads every field `data` uses. */
function dataContract(data: Entity): number {
  if (data.kind === "settings") {
    if (data.watchSpeech !== undefined) return watchSpeechContract;
    if (data.extraSessions !== undefined) return multipleSessionsContract;
    if (
      data.weeklyRuns !== undefined ||
      Object.values(data.dayPlans ?? {}).some((plan) => plan.run !== undefined)
    )
      return runningContract;
    if (data.customExercises !== undefined || data.exerciseLinks !== undefined)
      return 4;
    const three =
      contractThreeSettings.some((key) => data[key] !== undefined) ||
      data.routines.some(routineHasLoad) ||
      Object.values(data.dayPlans ?? {}).some((plan) =>
        routineHasLoad(plan.routine),
      );
    if (three) return 3;
    return data.nutrients === undefined ? 1 : 2;
  }
  if (data.kind === "meal" || data.kind === "regular") {
    if (
      data.nutrition !== undefined ||
      (data.kind === "regular" && data.servingGrams !== undefined)
    )
      return mealDetailsContract;
    return nutrients.some((nutrient) => data[nutrient] !== undefined) ? 2 : 1;
  }
  if (data.kind === "run" && (data.planSessionId || data.unplanned))
    return multipleSessionsContract;
  const workout =
    data.kind === "workout"
      ? data
      : data.kind === "workoutCorrection"
        ? data.replacement
        : null;
  if (workout?.planSessionId) return multipleSessionsContract;
  return workout?.exercises.some((item) => hasLoad(item.prescription)) ? 3 : 1;
}

export const photoTypes = ["image/jpeg", "image/png", "image/webp"] as const;

/** `POST /api/app/photos`: a JPEG, PNG or WebP photo of up to 2 MB. */
export const PhotoUpload = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(160),
    type: z.enum(photoTypes),
    base64: z
      .string()
      .max(2796204)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  })
  .strict();
export type PhotoUpload = z.infer<typeof PhotoUpload>;

export const PhotoSummary = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(photoTypes),
});
export type PhotoSummary = z.infer<typeof PhotoSummary>;

/** `GET /api/app/photos`. */
export const PhotoList = z.object({ photos: z.array(PhotoSummary) });

/** `GET /api/app/records`: every record the account holds. */
export const AppRecords = z.object({
  owner: z.string(),
  records: z.array(recordSchema),
  /**
   * The newest records contract Fitness stores, so a build offers only
   * fields Fitness can save. Fitness releases before contract 2 leave it
   * out, which means 1.
   */
  contract: z.number().int().positive().optional(),
});
export type AppRecords = z.infer<typeof AppRecords>;
