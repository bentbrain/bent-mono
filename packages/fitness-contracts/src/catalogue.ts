/**
 * The exercise catalogue: every movement Fitness can plan, with the
 * equipment it needs, how its load is measured and the defaults a routine
 * starts from. Routines copy an entry's prescription and keep its `id`, so
 * guides, history and suggestions follow the catalogue entry.
 */

/** Equipment an account can have available. */
export const equipmentTypes = [
  "dumbbells",
  "barbell",
  "squat-rack",
  "flat-bench",
  "adjustable-bench",
  "kettlebells",
  "cable-station",
  "lat-pulldown",
  "seated-row",
  "leg-press",
  "leg-curl",
  "leg-extension",
  "chest-press-machine",
  "shoulder-press-machine",
  "smith-machine",
  "pull-up-bar",
  "dip-station",
  "resistance-bands",
  "suspension-trainer",
] as const;
export type EquipmentType = (typeof equipmentTypes)[number];

export const equipmentNames: Record<EquipmentType, string> = {
  dumbbells: "Dumbbells",
  barbell: "Barbell and plates",
  "squat-rack": "Squat rack",
  "flat-bench": "Flat bench",
  "adjustable-bench": "Adjustable bench",
  kettlebells: "Kettlebells",
  "cable-station": "Cable station",
  "lat-pulldown": "Lat pulldown",
  "seated-row": "Seated cable row",
  "leg-press": "Leg press",
  "leg-curl": "Leg curl machine",
  "leg-extension": "Leg extension machine",
  "chest-press-machine": "Chest press machine",
  "shoulder-press-machine": "Shoulder press machine",
  "smith-machine": "Smith machine",
  "pull-up-bar": "Pull-up bar",
  "dip-station": "Dip station",
  "resistance-bands": "Resistance bands",
  "suspension-trainer": "Suspension trainer",
};

/** Equipment that also serves as another: an adjustable bench lays flat. */
const alsoServes: Partial<Record<EquipmentType, EquipmentType[]>> = {
  "adjustable-bench": ["flat-bench"],
};

/**
 * How an exercise's load is recorded. Weights are in kg.
 *
 * - `dumbbell`: one dumbbell; the other hand uses the same weight.
 * - `kettlebell`: one kettlebell.
 * - `barbell`: the whole bar, plates included.
 * - `machine` and `cable`: the weight the stack or pin shows.
 * - `bodyweight`: added weight, such as a belt or vest; 0 for none.
 * - `band`: no weight; progress by reps, time or a stronger band.
 */
export const loadTypes = [
  "dumbbell",
  "kettlebell",
  "barbell",
  "machine",
  "cable",
  "bodyweight",
  "band",
] as const;
export type LoadType = (typeof loadTypes)[number];

export const movementPatterns = [
  "squat",
  "hinge",
  "lunge",
  "horizontal-push",
  "vertical-push",
  "horizontal-pull",
  "vertical-pull",
  "core",
  "carry",
  "isolation",
] as const;
export type MovementPattern = (typeof movementPatterns)[number];

export const muscles = [
  "quads",
  "hamstrings",
  "glutes",
  "calves",
  "chest",
  "back",
  "shoulders",
  "biceps",
  "triceps",
  "forearms",
  "core",
] as const;
export type Muscle = (typeof muscles)[number];

export const levels = ["beginner", "intermediate", "advanced"] as const;
export type Level = (typeof levels)[number];

export type CatalogueExercise = {
  /** Never starts with `custom-`, which exercises written for one account use. */
  id: string;
  name: string;
  /**
   * Other names the exercise goes by. An exercise written for one account
   * under any of these names, or `name`, links to this entry.
   */
  aliases?: string[];
  /** Every item the exercise needs. An empty list needs only the floor. */
  equipment: EquipmentType[];
  load: LoadType;
  pattern: MovementPattern;
  muscles: Muscle[];
  level: Level;
  mode: "reps" | "seconds";
  /** Recorded for each side, left and right. */
  side: boolean;
  /** Starting prescription: sets, the rep or second range and rest in seconds. */
  sets: number;
  min: number;
  max: number;
  rest: number;
};

type Entry = Omit<CatalogueExercise, "side" | "rest" | "mode"> &
  Partial<Pick<CatalogueExercise, "side" | "rest" | "mode">>;
const entry = (value: Entry): CatalogueExercise => ({
  side: false,
  rest: 120,
  mode: "reps",
  ...value,
});

export const catalogue: CatalogueExercise[] = [
  entry({
    id: "squat",
    name: "Goblet squat",
    aliases: ["Dumbbell goblet squat"],
    equipment: ["dumbbells"],
    load: "dumbbell",
    pattern: "squat",
    muscles: ["quads", "glutes", "core"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "bench",
    name: "Flat dumbbell bench press",
    aliases: ["Dumbbell bench press", "Flat dumbbell press", "Bench press"],
    equipment: ["dumbbells", "flat-bench"],
    load: "dumbbell",
    pattern: "horizontal-push",
    muscles: ["chest", "triceps", "shoulders"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "row",
    name: "Supported one-arm row",
    aliases: [
      "One-arm dumbbell row",
      "Single-arm dumbbell row",
      "Bench-supported dumbbell row",
    ],
    equipment: ["dumbbells", "flat-bench"],
    load: "dumbbell",
    pattern: "horizontal-pull",
    muscles: ["back", "biceps"],
    level: "beginner",
    sets: 3,
    min: 10,
    max: 15,
    side: true,
  }),
  entry({
    id: "rdl",
    name: "Dumbbell Romanian deadlift",
    aliases: [
      "Romanian deadlift with dumbbells",
      "Dumbbell RDL",
      "Romanian deadlift",
      "RDL",
    ],
    equipment: ["dumbbells"],
    load: "dumbbell",
    pattern: "hinge",
    muscles: ["hamstrings", "glutes", "back"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "raise",
    name: "Lateral raise",
    aliases: ["Dumbbell lateral raise", "Side raise"],
    equipment: ["dumbbells"],
    load: "dumbbell",
    pattern: "isolation",
    muscles: ["shoulders"],
    level: "beginner",
    sets: 2,
    min: 12,
    max: 20,
    rest: 75,
  }),
  entry({
    id: "plank",
    name: "Forearm plank",
    aliases: ["Plank", "Front plank"],
    equipment: [],
    load: "bodyweight",
    pattern: "core",
    muscles: ["core"],
    level: "beginner",
    sets: 2,
    min: 20,
    max: 40,
    rest: 75,
    mode: "seconds",
  }),
  entry({
    id: "split",
    name: "Stationary split squat",
    aliases: ["Split squat", "Dumbbell split squat"],
    equipment: ["dumbbells"],
    load: "dumbbell",
    pattern: "lunge",
    muscles: ["quads", "glutes"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
    side: true,
  }),
  entry({
    id: "incline",
    name: "Low-incline dumbbell press",
    aliases: ["Incline dumbbell press", "Incline dumbbell bench press"],
    equipment: ["dumbbells", "adjustable-bench"],
    load: "dumbbell",
    pattern: "horizontal-push",
    muscles: ["chest", "shoulders", "triceps"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "press",
    name: "Seated dumbbell shoulder press",
    aliases: [
      "Seated dumbbell press",
      "Dumbbell shoulder press",
      "Shoulder press",
    ],
    equipment: ["dumbbells", "adjustable-bench"],
    load: "dumbbell",
    pattern: "vertical-push",
    muscles: ["shoulders", "triceps"],
    level: "beginner",
    sets: 2,
    min: 8,
    max: 12,
  }),
  entry({
    id: "curl",
    name: "Hammer curl",
    aliases: ["Dumbbell hammer curl"],
    equipment: ["dumbbells"],
    load: "dumbbell",
    pattern: "isolation",
    muscles: ["biceps", "forearms"],
    level: "beginner",
    sets: 2,
    min: 10,
    max: 15,
    rest: 75,
  }),
  entry({
    id: "barbell-back-squat",
    name: "Barbell back squat",
    aliases: ["Back squat", "Barbell squat"],
    equipment: ["barbell", "squat-rack"],
    load: "barbell",
    pattern: "squat",
    muscles: ["quads", "glutes", "core"],
    level: "intermediate",
    sets: 3,
    min: 6,
    max: 10,
    rest: 180,
  }),
  entry({
    id: "barbell-bench-press",
    name: "Barbell bench press",
    aliases: ["Bench press", "Flat barbell bench press", "Flat bench press"],
    equipment: ["barbell", "flat-bench", "squat-rack"],
    load: "barbell",
    pattern: "horizontal-push",
    muscles: ["chest", "triceps", "shoulders"],
    level: "intermediate",
    sets: 3,
    min: 6,
    max: 10,
    rest: 150,
  }),
  entry({
    id: "barbell-deadlift",
    name: "Conventional deadlift",
    aliases: ["Deadlift", "Barbell deadlift", "Conventional barbell deadlift"],
    equipment: ["barbell"],
    load: "barbell",
    pattern: "hinge",
    muscles: ["hamstrings", "glutes", "quads", "back", "forearms"],
    level: "intermediate",
    sets: 3,
    min: 5,
    max: 8,
    rest: 180,
  }),
  entry({
    id: "barbell-romanian-deadlift",
    name: "Barbell Romanian deadlift",
    aliases: ["Romanian deadlift", "RDL", "Barbell RDL"],
    equipment: ["barbell"],
    load: "barbell",
    pattern: "hinge",
    muscles: ["hamstrings", "glutes", "back"],
    level: "intermediate",
    sets: 3,
    min: 8,
    max: 12,
    rest: 150,
  }),
  entry({
    id: "pull-up",
    name: "Pull-up",
    aliases: ["Overhand pull-up", "Bodyweight pull-up"],
    equipment: ["pull-up-bar"],
    load: "bodyweight",
    pattern: "vertical-pull",
    muscles: ["back", "biceps", "core"],
    level: "intermediate",
    sets: 3,
    min: 5,
    max: 10,
    rest: 150,
  }),
  entry({
    id: "dip",
    name: "Parallel bar dip",
    aliases: ["Dip", "Chest dip", "Bar dip"],
    equipment: ["dip-station"],
    load: "bodyweight",
    pattern: "vertical-push",
    muscles: ["chest", "triceps", "shoulders"],
    level: "intermediate",
    sets: 3,
    min: 6,
    max: 12,
  }),
  entry({
    id: "lat-pulldown",
    name: "Lat pulldown",
    aliases: ["Wide-grip lat pulldown", "Cable lat pulldown", "Pulldown"],
    equipment: ["lat-pulldown"],
    load: "cable",
    pattern: "vertical-pull",
    muscles: ["back", "biceps"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "triceps-pushdown",
    name: "Cable triceps pushdown",
    aliases: ["Triceps pushdown", "Cable pushdown", "Triceps pressdown"],
    equipment: ["cable-station"],
    load: "cable",
    pattern: "isolation",
    muscles: ["triceps"],
    level: "beginner",
    sets: 3,
    min: 10,
    max: 15,
    rest: 75,
  }),
  entry({
    id: "barbell-overhead-press",
    name: "Standing barbell overhead press",
    aliases: [
      "Overhead press",
      "Barbell overhead press",
      "Standing barbell press",
      "Military press",
    ],
    equipment: ["barbell", "squat-rack"],
    load: "barbell",
    pattern: "vertical-push",
    muscles: ["shoulders", "triceps", "core"],
    level: "intermediate",
    sets: 3,
    min: 6,
    max: 10,
    rest: 150,
  }),
  entry({
    id: "barbell-bent-over-row",
    name: "Barbell bent-over row",
    aliases: ["Bent-over row", "Barbell row", "Bent-over barbell row"],
    equipment: ["barbell"],
    load: "barbell",
    pattern: "horizontal-pull",
    muscles: ["back", "biceps"],
    level: "intermediate",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "barbell-hip-thrust",
    name: "Barbell hip thrust",
    aliases: ["Hip thrust", "Bench hip thrust"],
    equipment: ["barbell", "flat-bench"],
    load: "barbell",
    pattern: "hinge",
    muscles: ["glutes", "hamstrings"],
    level: "intermediate",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "leg-press",
    name: "Seated leg press",
    // A plain "leg press" is often the 45-degree sled, a different machine.
    aliases: ["Seated leg press machine"],
    equipment: ["leg-press"],
    load: "machine",
    pattern: "squat",
    muscles: ["quads", "glutes"],
    level: "beginner",
    sets: 3,
    min: 10,
    max: 15,
  }),
  entry({
    id: "leg-extension",
    name: "Leg extension",
    aliases: ["Machine leg extension", "Seated leg extension"],
    equipment: ["leg-extension"],
    load: "machine",
    pattern: "isolation",
    muscles: ["quads"],
    level: "beginner",
    sets: 3,
    min: 10,
    max: 15,
    rest: 90,
  }),
  entry({
    id: "lying-leg-curl",
    name: "Lying leg curl",
    aliases: ["Prone leg curl", "Lying hamstring curl"],
    equipment: ["leg-curl"],
    load: "machine",
    pattern: "isolation",
    muscles: ["hamstrings"],
    level: "beginner",
    sets: 3,
    min: 10,
    max: 15,
    rest: 90,
  }),
  entry({
    id: "machine-chest-press",
    name: "Machine chest press",
    aliases: ["Chest press", "Seated chest press"],
    equipment: ["chest-press-machine"],
    load: "machine",
    pattern: "horizontal-push",
    muscles: ["chest", "shoulders", "triceps"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "machine-shoulder-press",
    name: "Machine shoulder press",
    aliases: ["Shoulder press machine", "Seated machine shoulder press"],
    equipment: ["shoulder-press-machine"],
    load: "machine",
    pattern: "vertical-push",
    muscles: ["shoulders", "triceps"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
  }),
  entry({
    id: "seated-cable-row",
    name: "Seated cable row",
    aliases: ["Cable row", "Seated row", "Low cable row"],
    equipment: ["seated-row"],
    load: "cable",
    pattern: "horizontal-pull",
    muscles: ["back", "biceps"],
    level: "beginner",
    sets: 3,
    min: 10,
    max: 12,
  }),
  entry({
    id: "face-pull",
    name: "Cable face pull",
    aliases: ["Face pull", "Rope face pull"],
    equipment: ["cable-station"],
    load: "cable",
    pattern: "horizontal-pull",
    muscles: ["shoulders", "back"],
    level: "beginner",
    sets: 3,
    min: 12,
    max: 15,
    rest: 75,
  }),
  entry({
    id: "cable-fly",
    name: "Cable chest fly",
    aliases: ["Cable fly", "Standing cable fly"],
    equipment: ["cable-station"],
    load: "cable",
    pattern: "isolation",
    muscles: ["chest", "shoulders"],
    level: "beginner",
    sets: 3,
    min: 10,
    max: 15,
    rest: 75,
  }),
  entry({
    id: "pallof-press",
    name: "Cable Pallof press",
    aliases: ["Pallof press", "Cable anti-rotation press"],
    equipment: ["cable-station"],
    load: "cable",
    pattern: "core",
    muscles: ["core"],
    level: "beginner",
    sets: 3,
    min: 8,
    max: 12,
    rest: 75,
    side: true,
  }),
];

const byId = new Map(catalogue.map((item) => [item.id, item]));
export function catalogueEntry(id: string): CatalogueExercise | undefined {
  return byId.get(id);
}

/** The equipment types `available` provides, including what each item also serves as. */
export function providedEquipment(available: readonly EquipmentType[]) {
  const provided = new Set<EquipmentType>(available);
  for (const item of available)
    for (const other of alsoServes[item] ?? []) provided.add(other);
  return provided;
}

/** The items an exercise needs that `available` lacks. */
export function missingEquipment(
  exercise: Pick<CatalogueExercise, "equipment">,
  available: readonly EquipmentType[],
): EquipmentType[] {
  const provided = providedEquipment(available);
  return exercise.equipment.filter((item) => !provided.has(item));
}
