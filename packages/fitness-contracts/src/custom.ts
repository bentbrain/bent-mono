/**
 * Exercises an assistant writes for one account when the catalogue has
 * nothing that fits, and the rules that link one to a catalogue entry once
 * the catalogue covers it. Both apps show them from these rules.
 */
import { z } from "zod";
import { catalogue, missingEquipment } from "./catalogue";
import type { CatalogueExercise } from "./catalogue";
import {
  customExercisePrefix,
  exercises,
  loadTypeOf,
  maximumExerciseLinks,
  settingsSchema,
} from "./domain";
import type { CustomExercise, Exercise, Routine, Settings } from "./domain";

type WithCustom = Pick<Settings, "customExercises"> | null | undefined;
type WithLinks =
  Pick<Settings, "customExercises" | "exerciseLinks"> | null | undefined;

/** Whether `id` names an exercise written for one account. */
export function isCustomExerciseId(id: string) {
  return id.startsWith(customExercisePrefix);
}

/** The account's custom exercise with `id`, if it has one. */
export function customExerciseFor(
  settings: WithCustom,
  id: string,
): CustomExercise | undefined {
  return settings?.customExercises?.find((item) => item.id === id);
}

/**
 * The exercise whose guide `id` opens: a custom exercise switched to the
 * catalogue opens the catalogue entry, such as from a workout started
 * before the switch.
 */
export function guideExerciseId(settings: WithLinks, id: string) {
  return customExerciseFor(settings, id)
    ? id
    : (settings?.exerciseLinks?.[id] ?? id);
}

/** The prescription a routine starts from for a custom exercise. */
export function customPrescription(exercise: CustomExercise): Exercise {
  const { id, name, sets, min, max, mode, side, rest, load } = exercise;
  return { id, name, sets, min, max, mode, side, rest, load };
}

/** Every exercise a routine can use: the catalogue's, then the account's own. */
export function libraryExercises(settings: WithCustom): Exercise[] {
  return [
    ...exercises,
    ...(settings?.customExercises ?? []).map(customPrescription),
  ];
}

/** An exercise's name from the catalogue or the account's custom exercises. */
export function exerciseNameFor(settings: WithCustom, id: string) {
  return (
    exercises.find((exercise) => exercise.id === id)?.name ??
    customExerciseFor(settings, id)?.name
  );
}

/** A YouTube search for videos of an exercise. */
export function demonstrationSearchUrl(name: string) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(
    `${name.trim()} exercise demonstration`,
  )}`;
}

const singular = (word: string) =>
  word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
    ? word.slice(0, -1)
    : word;

/**
 * An exercise name in lowercase words of letters and numbers in any script,
 * with the marks other scripts attach to letters, without accents on Latin
 * letters or punctuation, each in the singular: "Bicep Curls" and
 * "biceps curl" both read "bicep curl".
 */
export function normaliseExerciseName(name: string) {
  return (
    name
      .normalize("NFKD")
      // Accents on Latin letters go; marks that change a letter in other
      // scripts, such as Japanese voicing marks, stay.
      .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
      .normalize("NFC")
      .toLowerCase()
      .replace(/&/g, " and ")
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter(Boolean)
      .map(singular)
      .join(" ")
  );
}

/** Movement codes an assistant can choose when it proposes a custom exercise. */
export const customMovements = [
  "band-pull-apart",
  "box-jump",
  "cable-crunch",
  "cable-pull-through",
  "cable-woodchop",
  "copenhagen-plank",
  "dead-hang",
  "face-pull",
  "glute-ham-raise",
  "hanging-knee-raise",
  "hip-abduction",
  "hip-adduction",
  "landmine-press",
  "landmine-row",
  "nordic-curl",
  "pallof-press",
  "pec-deck",
  "pistol-squat",
  "sled-push",
  "straight-arm-pulldown",
  "wrist-curl",
] as const;
export const customMovementSchema = z.enum(customMovements);
export type CustomMovement = z.infer<typeof customMovementSchema>;

/**
 * Common exercise names the records contract 4 server used for demand. Demand counts a
 * custom exercise by name only when its whole name matches one of these
 * or a catalogue entry's name or alias, so a count never carries a
 * person's name or health details.
 */
const demandNames = [
  "arnold press",
  "assisted dip",
  "assisted pull up",
  "back extension",
  "band pull apart",
  "barbell bench press",
  "barbell curl",
  "barbell hip thrust",
  "barbell lunge",
  "barbell overhead press",
  "barbell row",
  "barbell shrug",
  "barbell squat",
  "bent over row",
  "bicep curl",
  "bird dog",
  "box jump",
  "box squat",
  "bulgarian split squat",
  "burpee",
  "cable crossover",
  "cable crunch",
  "cable curl",
  "cable face pull",
  "cable fly",
  "cable kickback",
  "cable lateral raise",
  "cable pull through",
  "cable row",
  "cable woodchop",
  "calf raise",
  "chest dip",
  "chest fly",
  "chest press",
  "chest supported row",
  "chin up",
  "close grip bench press",
  "concentration curl",
  "copenhagen plank",
  "crunch",
  "dead bug",
  "dead hang",
  "deadlift",
  "decline bench press",
  "decline push up",
  "dip",
  "dumbbell fly",
  "dumbbell pullover",
  "dumbbell shrug",
  "ez bar curl",
  "face pull",
  "farmer carry",
  "floor press",
  "front raise",
  "front squat",
  "glute bridge",
  "glute ham raise",
  "goblet squat",
  "good morning",
  "hack squat",
  "hammer curl",
  "hanging knee raise",
  "hanging leg raise",
  "hip abduction",
  "hip adduction",
  "hip thrust",
  "hollow hold",
  "incline bench press",
  "incline curl",
  "incline dumbbell press",
  "inverted row",
  "kettlebell deadlift",
  "kettlebell swing",
  "landmine press",
  "landmine row",
  "lat pulldown",
  "lateral raise",
  "leg curl",
  "leg extension",
  "leg press",
  "lunge",
  "lying leg curl",
  "lying triceps extension",
  "machine chest press",
  "machine row",
  "machine shoulder press",
  "mountain climber",
  "nordic curl",
  "overhead press",
  "overhead triceps extension",
  "pallof press",
  "pec deck",
  "pendlay row",
  "pistol squat",
  "plank",
  "preacher curl",
  "pull up",
  "push press",
  "push up",
  "rack pull",
  "rear delt fly",
  "renegade row",
  "reverse curl",
  "reverse fly",
  "reverse lunge",
  "romanian deadlift",
  "rope pushdown",
  "russian twist",
  "seated cable row",
  "seated calf raise",
  "seated leg curl",
  "shoulder press",
  "side plank",
  "single arm cable row",
  "single arm dumbbell row",
  "single arm landmine press",
  "single leg deadlift",
  "single leg glute bridge",
  "skull crusher",
  "sled push",
  "smith machine squat",
  "split squat",
  "squat",
  "standing calf raise",
  "step up",
  "straight arm pulldown",
  "suitcase carry",
  "sumo deadlift",
  "superman",
  "t bar row",
  "thruster",
  "trap bar deadlift",
  "triceps dip",
  "triceps extension",
  "triceps pushdown",
  "turkish get up",
  "upright row",
  "walking lunge",
  "wall sit",
  "wrist curl",
  "zercher squat",
];
const demandLabels = new Set(
  [
    ...demandNames,
    ...catalogue.flatMap((entry) => [entry.name, ...(entry.aliases ?? [])]),
  ].map(normaliseExerciseName),
);

/**
 * Used by the records contract 4 server fixture. It counts the normalised
 * name when it is a known exercise name, and otherwise "other", recording
 * only the equipment, load type and pattern.
 */
export function demandExerciseName(name: string) {
  const normalised = normaliseExerciseName(name);
  return demandLabels.has(normalised) ? normalised : "other";
}

/** Names that differ only in spacing match: "push-ups" and "pushup". */
const nameKey = (name: string) =>
  singular(normaliseExerciseName(name).replace(/ /g, ""));

type Matchable = Pick<
  CustomExercise,
  "name" | "mode" | "side" | "load" | "equipment"
>;

/**
 * The catalogue entry that covers `exercise`: one named the same, by its
 * name or an alias, that records it the same way (reps or seconds, each
 * side or not, and the same load type) and needs no equipment the exercise
 * doesn't use. Entries added to the catalogue later match the same way.
 */
export function catalogueMatch(
  exercise: Matchable,
  entries: readonly CatalogueExercise[] = catalogue,
): CatalogueExercise | undefined {
  const key = nameKey(exercise.name);
  return entries.find(
    (entry) =>
      entry.mode === exercise.mode &&
      entry.side === exercise.side &&
      entry.load === exercise.load &&
      missingEquipment(entry, exercise.equipment).length === 0 &&
      [entry.name, ...(entry.aliases ?? [])].some(
        (name) => nameKey(name) === key,
      ),
  );
}

/**
 * The account's custom exercise `id` and the catalogue entry that now
 * covers it, while the account can record another link and every routine
 * and dated plan records both the way the entry does.
 */
export function catalogueLinkFor(
  settings:
    | (Pick<Settings, "customExercises" | "exerciseLinks"> &
        Partial<Pick<Settings, "routines" | "dayPlans" | "extraSessions">>)
    | null
    | undefined,
  id: string,
  entries: readonly CatalogueExercise[] = catalogue,
) {
  if (Object.keys(settings?.exerciseLinks ?? {}).length >= maximumExerciseLinks)
    return undefined;
  const custom = customExerciseFor(settings, id);
  const entry = custom ? catalogueMatch(custom, entries) : undefined;
  if (!custom || !entry) return undefined;
  // While a routine or dated plan records either exercise another way, such
  // as in seconds or for each side, the switch waits: the two would share
  // one history.
  const planned = [
    ...(settings?.routines ?? []),
    ...Object.values(settings?.dayPlans ?? {}).flatMap((plan) =>
      plan.routine ? [plan.routine] : [],
    ),
    ...Object.values(settings?.extraSessions ?? {})
      .flat()
      .flatMap((plan) => (plan.type === "strength" ? [plan.routine] : [])),
  ].flatMap((routine) => routine.exercises);
  return planned.every(
    (exercise) =>
      (exercise.id !== id && exercise.id !== entry.id) ||
      (exercise.mode === entry.mode &&
        exercise.side === entry.side &&
        loadTypeOf(exercise) === entry.load),
  )
    ? { custom, entry }
    : undefined;
}

/**
 * Settings that use catalogue `entry` in place of custom exercise `id`:
 * routines and dated plans keep their sets, ranges and rest, and a routine
 * that already has the entry drops the custom exercise. The custom exercise
 * is removed, and `exerciseLinks` records the switch so its recorded results
 * count toward the entry for last results, weight suggestions and progress.
 * Recorded workouts keep the custom exercise's name and results.
 */
export function linkToCatalogue(
  settings: Settings,
  id: string,
  entry: CatalogueExercise,
): Settings {
  const relink = (routine: Routine): Routine => {
    // Drop the custom exercise from a routine that already has the entry
    // recorded the same way.
    const has = routine.exercises.some(
      (exercise) =>
        exercise.id === entry.id &&
        exercise.mode === entry.mode &&
        exercise.side === entry.side,
    );
    return {
      ...routine,
      exercises: routine.exercises.flatMap((exercise) => {
        if (exercise.id !== id) return [exercise];
        if (has) return [];
        return [
          {
            id: entry.id,
            name: entry.name,
            mode: entry.mode,
            side: entry.side,
            sets: exercise.sets,
            min: exercise.min,
            max: exercise.max,
            rest: exercise.rest,
          },
        ];
      }),
    };
  };
  const remaining = (settings.customExercises ?? []).filter(
    (item) => item.id !== id,
  );
  const next: Settings = {
    ...settings,
    routines: settings.routines.map(relink),
    ...(settings.dayPlans
      ? {
          dayPlans: Object.fromEntries(
            Object.entries(settings.dayPlans).map(([date, plan]) => [
              date,
              plan.routine ? { ...plan, routine: relink(plan.routine) } : plan,
            ]),
          ),
        }
      : {}),
    ...(settings.extraSessions
      ? {
          extraSessions: Object.fromEntries(
            Object.entries(settings.extraSessions).map(([date, sessions]) => [
              date,
              sessions.map((session) =>
                session.type === "strength"
                  ? { ...session, routine: relink(session.routine) }
                  : session,
              ),
            ]),
          ),
        }
      : {}),
  };
  delete next.customExercises;
  return settingsSchema.parse({
    ...next,
    ...(remaining.length ? { customExercises: remaining } : {}),
    exerciseLinks: { ...settings.exerciseLinks, [id]: entry.id },
  });
}
