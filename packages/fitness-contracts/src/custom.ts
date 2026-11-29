/**
 * Exercises an assistant writes for one account when the catalogue has
 * nothing that fits, and the rules that link one to a catalogue entry once
 * the catalogue covers it. Both apps show them from these rules.
 */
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

/**
 * Words exercise names are made of. Demand counts a custom exercise by name
 * only when every word is one of these, so names never carry a person's
 * name or health details into the shared count.
 */
const exerciseWords = new Set(
  [
    "a",
    "ab",
    "abs",
    "abductor",
    "adductor",
    "alternating",
    "and",
    "ankle",
    "arm",
    "around",
    "assisted",
    "back",
    "ball",
    "band",
    "banded",
    "bar",
    "barbell",
    "bear",
    "bench",
    "bent",
    "bicep",
    "bird",
    "board",
    "body",
    "bodyweight",
    "box",
    "bridge",
    "bug",
    "bulgarian",
    "burpee",
    "butterfly",
    "cable",
    "calf",
    "carry",
    "chest",
    "chin",
    "chop",
    "clam",
    "clean",
    "climber",
    "close",
    "concentration",
    "copenhagen",
    "core",
    "crawl",
    "cross",
    "crunch",
    "crusher",
    "curl",
    "dead",
    "deadlift",
    "decline",
    "deficit",
    "delt",
    "dip",
    "dog",
    "donkey",
    "double",
    "down",
    "drag",
    "dumbbell",
    "eccentric",
    "elbow",
    "elevated",
    "extension",
    "external",
    "face",
    "farmer",
    "fire",
    "flat",
    "floor",
    "fly",
    "flye",
    "foot",
    "forearm",
    "front",
    "glute",
    "goblet",
    "good",
    "grip",
    "hack",
    "half",
    "ham",
    "hammer",
    "hamstring",
    "hand",
    "hang",
    "hanging",
    "heel",
    "hex",
    "high",
    "hip",
    "hold",
    "hollow",
    "hop",
    "hydrant",
    "in",
    "incline",
    "internal",
    "isometric",
    "jack",
    "jerk",
    "jump",
    "kettlebell",
    "kickback",
    "knee",
    "kneeling",
    "landmine",
    "lat",
    "lateral",
    "leg",
    "lever",
    "lift",
    "low",
    "lunge",
    "lying",
    "machine",
    "march",
    "medicine",
    "military",
    "morning",
    "mountain",
    "neutral",
    "nordic",
    "oblique",
    "of",
    "on",
    "one",
    "out",
    "over",
    "overhead",
    "pallof",
    "parallel",
    "pause",
    "paused",
    "pec",
    "pendlay",
    "pike",
    "pin",
    "pistol",
    "plank",
    "plate",
    "plyo",
    "power",
    "preacher",
    "press",
    "prone",
    "pull",
    "pulldown",
    "pullover",
    "pullup",
    "push",
    "pushdown",
    "pushup",
    "quad",
    "rack",
    "raise",
    "rear",
    "renegade",
    "reverse",
    "ring",
    "romanian",
    "rope",
    "rotation",
    "row",
    "russian",
    "seal",
    "seated",
    "shoulder",
    "shrug",
    "side",
    "single",
    "sissy",
    "sit",
    "situp",
    "skater",
    "skull",
    "sled",
    "slider",
    "smith",
    "snatch",
    "split",
    "squat",
    "stability",
    "staggered",
    "stance",
    "standing",
    "star",
    "step",
    "stiff",
    "straight",
    "suitcase",
    "sumo",
    "superman",
    "supine",
    "suspension",
    "swing",
    "t",
    "tall",
    "tempo",
    "the",
    "thrust",
    "thruster",
    "tibialis",
    "to",
    "toe",
    "trap",
    "tricep",
    "turkish",
    "twist",
    "two",
    "under",
    "up",
    "upright",
    "v",
    "w",
    "walk",
    "walking",
    "wall",
    "weighted",
    "wide",
    "with",
    "windmill",
    "woodchop",
    "wrist",
    "y",
    "z",
    "zercher",
  ].map(normaliseExerciseName),
);

/**
 * How demand counts a custom exercise's name: normalised, when it has at
 * most six words and every word is a common exercise word, and otherwise
 * "other", so the count keeps only the equipment, load type and pattern.
 */
export function demandExerciseName(name: string) {
  const normalised = normaliseExerciseName(name);
  const words = normalised.split(" ");
  return normalised &&
    words.length <= 6 &&
    words.every((word) => exerciseWords.has(word))
    ? normalised
    : "other";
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
        Partial<Pick<Settings, "routines" | "dayPlans">>)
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
  };
  delete next.customExercises;
  return settingsSchema.parse({
    ...next,
    ...(remaining.length ? { customExercises: remaining } : {}),
    exerciseLinks: { ...settings.exerciseLinks, [id]: entry.id },
  });
}
