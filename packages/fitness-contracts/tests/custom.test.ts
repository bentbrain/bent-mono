import { describe, expect, test } from "bun:test";
import { catalogue } from "../src/catalogue";
import type { CatalogueExercise } from "../src/catalogue";
import {
  catalogueLinkFor,
  demandExerciseName,
  guideExerciseId,
  catalogueMatch,
  customPrescription,
  demonstrationSearchUrl,
  exerciseNameFor,
  libraryExercises,
  linkToCatalogue,
  normaliseExerciseName,
} from "../src/custom";
import { strengthSeries } from "../src/progress";
import {
  createWorkout,
  customExercisePrefix,
  lastExercise,
  maximumCustomExercises,
  maximumExerciseLinks,
  customExerciseSchema,
  defaultSettings,
  loadTag,
  settingsSchema,
} from "../src/domain";
import type {
  CustomExercise,
  Exercise,
  RecordEntry,
  Settings,
} from "../src/domain";
import { requiredContract, storedExercises } from "../src/app";
import { checkPlan } from "../src/plan";
import { reviewPlan, storePlan } from "../src/proposal";
import type { PlanProposal } from "../src/proposal";

const highRow: CustomExercise = {
  id: "custom-cable-high-row",
  name: "Cable high row",
  equipment: ["cable-station"],
  load: "cable",
  pattern: "horizontal-pull",
  muscles: ["shoulders", "back"],
  mode: "reps",
  side: false,
  sets: 3,
  min: 12,
  max: 15,
  rest: 75,
  setup: "Set a rope at upper chest height. Hold an end in each hand.",
  steps: [
    "Step back until your arms are straight.",
    "Pull the rope toward your face, elbows high.",
    "Return slowly.",
  ],
  avoid: "Avoid leaning back or shrugging.",
};

function withCustom(custom: CustomExercise[] = [highRow]): Settings {
  const settings = defaultSettings("2026-11-02", "UTC");
  const routine = settings.routines[0];
  if (!routine) throw new Error("Expected a routine.");
  return settingsSchema.parse({
    ...settings,
    customExercises: custom,
    routines: [
      {
        ...routine,
        exercises: [...routine.exercises, ...custom.map(customPrescription)],
      },
      ...settings.routines.slice(1),
    ],
    dayPlans: {
      "2026-11-03": {
        type: "strength",
        routine: {
          ...routine,
          exercises: [...custom.map(customPrescription)],
        },
      },
    },
  });
}

describe("custom exercises", () => {
  test("use an id namespace the catalogue never uses", () => {
    expect(
      catalogue.filter((entry) => entry.id.startsWith(customExercisePrefix)),
    ).toEqual([]);
    expect(customExerciseSchema.safeParse(highRow).success).toBe(true);
    for (const id of ["squat", "custom-", "custom-Face", "custom--pull"])
      expect(customExerciseSchema.safeParse({ ...highRow, id }).success).toBe(
        false,
      );
  });
  test("need a written guide and an ordered range", () => {
    expect(
      customExerciseSchema.safeParse({ ...highRow, steps: [] }).success,
    ).toBe(false);
    expect(
      customExerciseSchema.safeParse({ ...highRow, min: 16 }).success,
    ).toBe(false);
    expect(
      customExerciseSchema.safeParse({ ...highRow, max: 15.5 }).success,
    ).toBe(false);
    expect(
      customExerciseSchema.safeParse({ ...highRow, muscles: [] }).success,
    ).toBe(false);
  });
  test("settings keep each custom exercise once", () => {
    const settings = withCustom();
    expect(
      settingsSchema.safeParse({
        ...settings,
        customExercises: [highRow, highRow],
      }).success,
    ).toBe(false);
    expect(
      settingsSchema.safeParse({ ...settings, customExercises: [] }).success,
    ).toBe(false);
  });
  test("need records contract 4", () => {
    const settings = withCustom();
    expect(requiredContract(settings)).toBe(4);
    const without: Settings = { ...settings };
    delete without.customExercises;
    expect(requiredContract(without)).toBe(3);
  });
  test("join the exercise library with their load type", () => {
    const settings = withCustom();
    const library = libraryExercises(settings);
    expect(library.slice(0, catalogue.length).map((e) => e.id)).toEqual(
      catalogue.map((e) => e.id),
    );
    const custom = library.at(-1);
    expect(custom).toEqual({
      id: highRow.id,
      name: "Cable high row",
      sets: 3,
      min: 12,
      max: 15,
      mode: "reps",
      side: false,
      rest: 75,
      load: "cable",
    });
    expect(custom && loadTag(custom)).toBe("Stack weight");
    expect(exerciseNameFor(settings, highRow.id)).toBe("Cable high row");
    expect(exerciseNameFor(settings, "squat")).toBe("Goblet squat");
    expect(exerciseNameFor(undefined, highRow.id)).toBeUndefined();
    expect(libraryExercises(undefined)).toHaveLength(catalogue.length);
  });
  test("search YouTube for a demonstration", () => {
    expect(demonstrationSearchUrl(" Cable high row ")).toBe(
      "https://www.youtube.com/results?search_query=Cable%20high%20row%20exercise%20demonstration",
    );
  });
  test("pass the plan checks when routines record them their way", () => {
    const settings = withCustom();
    const check = checkPlan(settings);
    expect(check.ok).toBe(true);
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a routine.");
    const wrong = {
      ...settings,
      routines: [
        {
          ...routine,
          exercises: routine.exercises.map((e) =>
            e.id === highRow.id ? { ...e, load: "machine" as const } : e,
          ),
        },
      ],
    };
    const failed = checkPlan(wrong);
    expect(failed.ok).toBe(false);
    if (!failed.ok)
      expect(failed.errors.map((e) => e.message)).toEqual([
        "Strength A: Cable high row records cable load.",
      ]);
    const unknown = checkPlan({ ...settings, customExercises: undefined });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok)
      expect(unknown.errors[0]?.message).toBe(
        "Strength A: custom-cable-high-row is not in the exercise catalogue or the custom exercises.",
      );
    const gym = checkPlan({ ...settings, availableEquipment: ["dumbbells"] });
    expect(gym.ok && gym.warnings.map((w) => w.message)).toContain(
      "Strength A: Cable high row needs cable station, which the equipment list does not include.",
    );
  });
  test("start workouts with their load type", () => {
    const settings = withCustom();
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a routine.");
    const workout = createWorkout(settings, routine, "2026-11-30", false, []);
    expect(workout.exercises.at(-1)?.prescription.load).toBe("cable");
  });
});

describe("catalogue links", () => {
  test("names match regardless of case, accents, punctuation, spacing and plurals", () => {
    expect(normaliseExerciseName("  Bicep Curls! ")).toBe("bicep curl");
    expect(normaliseExerciseName("Biceps curl")).toBe("bicep curl");
    expect(normaliseExerciseName("Café press & hold")).toBe(
      "cafe press and hold",
    );
    // Letters in other scripts count, so different names stay different.
    expect(normaliseExerciseName("バンド・プルアパート")).toBe(
      "バンド プルアパート",
    );
    expect(normaliseExerciseName("バンドカール")).not.toBe(
      normaliseExerciseName("バンド・プルアパート"),
    );
    // Vowel signs in Devanagari stay with their letters.
    expect(normaliseExerciseName("खींच")).not.toBe(
      normaliseExerciseName("खांच"),
    );
    const pushUp = {
      name: "Push-ups",
      equipment: [],
      mode: "reps" as const,
      side: false,
      load: "bodyweight" as const,
    };
    const entry: CatalogueExercise = {
      id: "push-up",
      name: "Pushup",
      equipment: [],
      load: "bodyweight",
      pattern: "horizontal-push",
      muscles: ["chest"],
      level: "beginner",
      mode: "reps",
      side: false,
      sets: 3,
      min: 8,
      max: 12,
      rest: 90,
    };
    expect(catalogueMatch(pushUp, [entry])).toBe(entry);
  });
  test("match a catalogue name or alias that records the exercise the same way", () => {
    const goblet = {
      name: "dumbbell goblet squats",
      equipment: ["dumbbells" as const],
      mode: "reps" as const,
      side: false,
      load: "dumbbell" as const,
    };
    expect(catalogueMatch(goblet)?.id).toBe("squat");
    expect(catalogueMatch({ ...goblet, name: "Goblet Squat" })?.id).toBe(
      "squat",
    );
    // A kettlebell goblet squat records a different load.
    expect(catalogueMatch({ ...goblet, load: "kettlebell" })).toBeUndefined();
    expect(catalogueMatch({ ...goblet, side: true })).toBeUndefined();
    expect(catalogueMatch(highRow)).toBeUndefined();
  });
  test("common names match the dumbbell entry for dumbbells and the barbell entry for a barbell", () => {
    const dumbbells = {
      equipment: ["dumbbells" as const, "flat-bench" as const],
      mode: "reps" as const,
      side: false,
      load: "dumbbell" as const,
    };
    const barbell = {
      ...dumbbells,
      equipment: [
        "barbell" as const,
        "flat-bench" as const,
        "squat-rack" as const,
      ],
      load: "barbell" as const,
    };
    for (const [name, dumbbell] of [
      ["Romanian deadlift", "rdl"],
      ["RDL", "rdl"],
      ["Bench press", "bench"],
    ] as const) {
      expect(catalogueMatch({ ...dumbbells, name })?.id).toBe(dumbbell);
      expect(catalogueMatch({ ...barbell, name })?.load).toBe("barbell");
    }
    expect(
      catalogueMatch({
        ...dumbbells,
        name: "Shoulder press",
        equipment: ["dumbbells", "adjustable-bench"],
      })?.id,
    ).toBe("press");
  });
  test("a leg press by its general name doesn't match the seated machine", () => {
    // A 45-degree sled leg press uses the same equipment type and load.
    const sled = {
      name: "Leg press",
      equipment: ["leg-press" as const],
      mode: "reps" as const,
      side: false,
      load: "machine" as const,
    };
    expect(catalogueMatch(sled)).toBeUndefined();
    expect(
      catalogueMatch({ ...sled, name: "Machine leg press" }),
    ).toBeUndefined();
    expect(
      catalogueMatch({ ...sled, name: "45-degree leg press" }),
    ).toBeUndefined();
    expect(catalogueMatch({ ...sled, name: "Seated leg press" })?.id).toBe(
      "leg-press",
    );
    expect(
      catalogueMatch({ ...sled, name: "Seated leg press machine" })?.id,
    ).toBe("leg-press");
  });
  test("an entry that needs equipment the exercise doesn't use doesn't match", () => {
    // The seated press needs a bench; a press done standing doesn't.
    const press = {
      name: "Seated dumbbell press",
      equipment: ["dumbbells" as const],
      mode: "reps" as const,
      side: false,
      load: "dumbbell" as const,
    };
    expect(catalogueMatch(press)).toBeUndefined();
    expect(
      catalogueMatch({ ...press, equipment: ["dumbbells", "adjustable-bench"] })
        ?.id,
    ).toBe("press");
    expect(
      catalogueMatch({ ...press, name: "Dumbbell shoulder press" }),
    ).toBeUndefined();
  });
  test("find entries added to the catalogue later", () => {
    const settings = withCustom();
    expect(catalogueLinkFor(settings, highRow.id)).toBeUndefined();
    const later: CatalogueExercise = {
      id: "high-row",
      name: "Rope high row",
      aliases: ["Cable high row"],
      equipment: ["cable-station"],
      load: "cable",
      pattern: "horizontal-pull",
      muscles: ["shoulders", "back"],
      level: "beginner",
      mode: "reps",
      side: false,
      sets: 3,
      min: 12,
      max: 15,
      rest: 75,
    };
    const link = catalogueLinkFor(settings, highRow.id, [...catalogue, later]);
    expect(link?.entry).toBe(later);
    expect(link?.custom).toEqual(highRow);
  });
  test("linking switches routines and dated plans and removes the custom exercise", () => {
    const pullApart: CustomExercise = {
      ...highRow,
      id: "custom-band-pull-apart",
      name: "Band pull-apart",
      load: "band",
      equipment: ["resistance-bands"],
    };
    const settings = withCustom([highRow, pullApart]);
    const entry: CatalogueExercise = {
      id: "high-row",
      name: "Rope high row",
      equipment: ["cable-station"],
      load: "cable",
      pattern: "horizontal-pull",
      muscles: ["shoulders"],
      level: "beginner",
      mode: "reps",
      side: false,
      sets: 2,
      min: 10,
      max: 20,
      rest: 60,
    };
    const linked = linkToCatalogue(settings, highRow.id, entry);
    expect(linked.customExercises).toEqual([pullApart]);
    const first = linked.routines[0]?.exercises.find(
      (e) => e.id === "high-row",
    );
    // The routine keeps its own prescription.
    expect(first).toEqual({
      id: "high-row",
      name: "Rope high row",
      mode: "reps",
      side: false,
      sets: 3,
      min: 12,
      max: 15,
      rest: 75,
    });
    expect(
      linked.dayPlans?.["2026-11-03"]?.routine?.exercises.map((e) => e.id),
    ).toEqual(["high-row", "custom-band-pull-apart"]);
    const all = linkToCatalogue(
      linkToCatalogue(settings, highRow.id, entry),
      pullApart.id,
      { ...entry, id: "pull-apart", name: "Band pull-apart", load: "band" },
    );
    expect("customExercises" in all).toBe(false);
    expect(all.exerciseLinks).toEqual({
      [highRow.id]: "high-row",
      [pullApart.id]: "pull-apart",
    });
    // The links need contract 4.
    expect(requiredContract(all)).toBe(4);
  });
  test("linking drops the custom exercise from a routine that already has the entry", () => {
    const squatLike: CustomExercise = {
      ...highRow,
      id: "custom-squat",
      name: "Squat",
      load: "dumbbell",
    };
    const settings = withCustom([squatLike]);
    const squat = catalogue.find((e) => e.id === "squat");
    if (!squat) throw new Error("Expected the goblet squat.");
    const linked = linkToCatalogue(settings, squatLike.id, squat);
    expect(linked.routines[0]?.exercises.map((e) => e.id)).toEqual([
      "squat",
      "bench",
      "row",
      "rdl",
      "raise",
      "plank",
    ]);
    expect(linked.dayPlans?.["2026-11-03"]?.routine?.exercises).toHaveLength(1);
  });
});

describe("proposals with custom exercises", () => {
  const today = "2026-11-30";
  let next = 0;
  const ids = () =>
    `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
  const proposal: PlanProposal = {
    summary: "Upper body with a cable station.",
    schedule: ["strength", "rest", "rest", "rest", "strength", "rest", "rest"],
    customExercises: [highRow],
    routines: [
      {
        name: "Upper",
        exercises: [
          { id: "bench", sets: 3, min: 8, max: 12 },
          { id: highRow.id, sets: 3, min: 12, max: 15 },
        ],
      },
    ],
  };
  test("accepting saves the custom exercises the routines use", () => {
    const settings = defaultSettings("2026-11-02", "UTC");
    const check = reviewPlan(settings, storePlan(proposal, ids), today);
    if (!check.ok) throw new Error(JSON.stringify(check.errors));
    expect(check.settings.customExercises).toEqual([highRow]);
    expect(check.settings.routines[0]?.exercises[1]).toEqual({
      ...customPrescription(highRow),
    });
    // A later plan without it keeps it in the account, so its id keeps
    // naming the same movement.
    const unused = reviewPlan(
      check.settings,
      storePlan(
        {
          ...proposal,
          customExercises: undefined,
          routines: [
            {
              name: "Upper",
              exercises: [{ id: "bench", sets: 3, min: 8, max: 12 }],
            },
          ],
        },
        ids,
      ),
      today,
    );
    expect(unused.ok && unused.settings.customExercises).toEqual([highRow]);
  });
  test("routines can use the account's custom exercises", () => {
    const settings = withCustom();
    const check = reviewPlan(
      settings,
      storePlan({ ...proposal, customExercises: undefined }, ids),
      today,
    );
    if (!check.ok) throw new Error(JSON.stringify(check.errors));
    expect(check.settings.customExercises).toEqual([highRow]);
  });
  test("a custom exercise the catalogue covers is an error", () => {
    const check = reviewPlan(
      defaultSettings("2026-11-02", "UTC"),
      storePlan(
        {
          ...proposal,
          customExercises: [
            highRow,
            {
              ...highRow,
              id: "custom-goblet-squat",
              name: "Goblet squats",
              load: "dumbbell",
              equipment: ["dumbbells"],
            },
            highRow,
          ],
        },
        ids,
      ),
      today,
    );
    expect(check.ok).toBe(false);
    if (!check.ok)
      expect(check.errors.map((e) => e.message)).toEqual([
        "Goblet squats isn't in any routine. Use it in a routine or leave it out.",
        "Goblet squats is in the exercise catalogue as squat. Use that id instead of writing it.",
        "Cable high row: give each custom exercise its own id.",
      ]);
  });
  test("a stored proposal keeps a custom exercise the catalogue added later", () => {
    // Stored before the catalogue had the face pull; the owner can accept it
    // and switch to the catalogue entry afterwards.
    const facePull = { ...highRow, id: "custom-face-pull", name: "Face pull" };
    const plan = storePlan(
      {
        ...proposal,
        customExercises: [facePull],
        routines: [
          {
            name: "Upper",
            exercises: [{ id: facePull.id, sets: 3, min: 12, max: 15 }],
          },
        ],
      },
      ids,
    );
    const settings = defaultSettings("2026-11-02", "UTC");
    expect(reviewPlan(settings, plan, today).ok).toBe(false);
    const stored = reviewPlan(settings, plan, today, [], { stored: true });
    if (!stored.ok) throw new Error(JSON.stringify(stored.errors));
    expect(stored.settings.customExercises).toEqual([facePull]);
    expect(catalogueLinkFor(stored.settings, facePull.id)?.entry.id).toBe(
      "face-pull",
    );
  });
  test("a custom exercise may repeat a catalogue entry Fitness can't save yet", () => {
    // While Fitness stores contract 4, the catalogue's face pull can't be
    // saved, so an assistant can write one.
    const facePull = { ...highRow, id: "custom-face-pull", name: "Face pull" };
    const plan = storePlan(
      {
        ...proposal,
        customExercises: [facePull],
        routines: [
          {
            name: "Upper",
            exercises: [{ id: facePull.id, sets: 3, min: 12, max: 15 }],
          },
        ],
      },
      ids,
    );
    const settings = defaultSettings("2026-11-02", "UTC");
    const four = reviewPlan(settings, plan, today, [], {
      entries: storedExercises(catalogue, 4),
    });
    if (!four.ok) throw new Error(JSON.stringify(four.errors));
    expect(four.settings.customExercises).toEqual([facePull]);
    expect(
      reviewPlan(settings, plan, today, [], {
        entries: storedExercises(catalogue, 5),
      }).ok,
    ).toBe(false);
  });
  test("an unknown custom id is an error", () => {
    const check = reviewPlan(
      defaultSettings("2026-11-02", "UTC"),
      storePlan({ ...proposal, customExercises: undefined }, ids),
      today,
    );
    expect(check.ok).toBe(false);
    if (!check.ok)
      expect(check.errors[0]?.message).toBe(
        "Upper: custom-cable-high-row is not in the exercise catalogue or the custom exercises.",
      );
  });
});

describe("custom exercise ids", () => {
  const today = "2026-11-30";
  const ids = () => crypto.randomUUID();
  const reuse = (custom: CustomExercise): PlanProposal => ({
    summary: "Pulling day.",
    schedule: ["strength", "rest", "rest", "rest", "rest", "rest", "rest"],
    customExercises: [custom],
    routines: [
      {
        name: "Pull",
        exercises: [{ id: custom.id, sets: 3, min: 12, max: 15 }],
      },
    ],
  });
  test("a proposal can rewrite an exercise's guide under its id", () => {
    const check = reviewPlan(
      withCustom(),
      storePlan(
        reuse({ ...highRow, name: "Cable High Rows", avoid: "Go slowly." }),
        ids,
      ),
      today,
    );
    if (!check.ok) throw new Error(JSON.stringify(check.errors));
    expect(check.settings.customExercises?.[0]?.avoid).toBe("Go slowly.");
  });
  test("a proposal can't reuse an id for another movement or way of recording", () => {
    for (const changed of [
      { ...highRow, name: "Sled drag" },
      { ...highRow, mode: "seconds" as const, min: 20, max: 30 },
      { ...highRow, load: "band" as const },
    ]) {
      const check = reviewPlan(
        withCustom(),
        storePlan(reuse(changed), ids),
        today,
      );
      expect(check.ok).toBe(false);
      if (!check.ok)
        expect(check.errors.map((e) => e.message)).toContain(
          "custom-cable-high-row is Cable high row in this account. Keep its name and how it is recorded, or give a new exercise its own id.",
        );
    }
  });
  test("a proposal can't reuse an id its recorded workouts used for another movement", () => {
    const settings = withCustom();
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a routine.");
    const workout = createWorkout(settings, routine, "2026-11-23", false, []);
    const records: RecordEntry[] = [
      {
        id: crypto.randomUUID(),
        revision: 1,
        updatedAt: "2026-11-23T10:00:00.000Z",
        data: workout,
      },
    ];
    // A later plan dropped the high row, so the account no longer has it.
    const without: Settings = { ...defaultSettings("2026-11-02", "UTC") };
    const pushdown = {
      ...highRow,
      name: "Cable triceps pushdown",
      muscles: ["triceps" as const],
    };
    const check = reviewPlan(
      without,
      storePlan(reuse(pushdown), ids),
      today,
      records,
    );
    expect(check.ok).toBe(false);
    if (!check.ok)
      expect(check.errors[0]?.message).toBe(
        "custom-cable-high-row is Cable high row in this account. Keep its name and how it is recorded, or give a new exercise its own id.",
      );
    expect(
      reviewPlan(without, storePlan(reuse(highRow), ids), today, records).ok,
    ).toBe(true);
    // A hidden workout still reserves its ids, since History can restore it.
    const hidden: RecordEntry[] = [
      ...records,
      {
        id: crypto.randomUUID(),
        revision: 1,
        updatedAt: "2026-11-24T10:00:00.000Z",
        data: {
          kind: "workoutCorrection",
          workoutId: records[0]?.id ?? "",
          replacement: null,
          reason: "Logged twice",
        },
      },
    ];
    expect(
      reviewPlan(without, storePlan(reuse(pushdown), ids), today, hidden).ok,
    ).toBe(false);
  });
  test("a proposal can't reuse the id of an exercise switched to the catalogue", () => {
    const later: CatalogueExercise = {
      id: "high-row",
      name: "Cable high row",
      equipment: ["cable-station"],
      load: "cable",
      pattern: "horizontal-pull",
      muscles: ["shoulders"],
      level: "beginner",
      mode: "reps",
      side: false,
      sets: 3,
      min: 12,
      max: 15,
      rest: 75,
    };
    const linked = linkToCatalogue(withCustom(), highRow.id, later);
    const check = reviewPlan(linked, storePlan(reuse(highRow), ids), today);
    expect(check.ok).toBe(false);
    if (!check.ok)
      expect(check.errors[0]?.message).toBe(
        "custom-cable-high-row was switched to the catalogue's high-row. Use high-row, or give a new exercise its own id.",
      );
  });
});

describe("results after switching to the catalogue", () => {
  test("count toward the catalogue entry for last results, suggestions and progress", () => {
    const squatLike: CustomExercise = {
      ...highRow,
      id: "custom-dumbbell-squat",
      name: "Dumbbell squat",
      load: "dumbbell",
      equipment: ["dumbbells"],
      min: 8,
      max: 12,
    };
    const settings = withCustom([squatLike]);
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a routine.");
    const done = createWorkout(settings, routine, "2026-11-23", false, []);
    const workout = {
      ...done,
      finishedAt: "2026-11-23T10:00:00.000Z",
      exercises: done.exercises.map((e) => ({
        ...e,
        sets: e.sets.map((set) => ({
          ...set,
          loadKg: 20,
          value: e.prescription.max,
          right: e.prescription.side ? e.prescription.max : null,
          done: true,
        })),
      })),
    };
    const history: RecordEntry[] = [
      {
        id: crypto.randomUUID(),
        revision: 1,
        updatedAt: "2026-11-23T10:00:00.000Z",
        data: workout,
      },
    ];
    const squat = catalogue.find((e) => e.id === "squat");
    if (!squat) throw new Error("Expected the goblet squat.");
    const linked = linkToCatalogue(settings, squatLike.id, squat);
    const only = history.map((r) => ({
      ...r,
      data:
        r.data.kind === "workout"
          ? {
              ...r.data,
              exercises: r.data.exercises.filter(
                (e) => e.prescription.id === squatLike.id,
              ),
            }
          : r.data,
    }));
    expect(lastExercise(only, "squat")).toBeUndefined();
    // A workout started before the switch still names the custom exercise.
    expect(
      lastExercise(only, squatLike.id, linked.exerciseLinks)?.prescription.id,
    ).toBe(squatLike.id);
    expect(
      lastExercise(only, "squat", linked.exerciseLinks)?.prescription.id,
    ).toBe(squatLike.id);
    const next = createWorkout(
      linked,
      present(linked.routines[0]),
      "2026-11-30",
      false,
      only,
    );
    // The custom squat's 20 kg carries over to the catalogue squat.
    expect(next.exercises[0]?.prescription.id).toBe("squat");
    expect(next.exercises[0]?.sets[0]?.loadKg).toBeGreaterThan(0);
    expect(strengthSeries(only).map((s) => s.key)).toEqual([
      "custom-dumbbell-squat:reps:single",
    ]);
    expect(
      strengthSeries(only, linked.exerciseLinks).map((s) => s.key),
    ).toEqual(["squat:reps:single"]);
  });
});

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected a value.");
  return value;
}

describe("demand names", () => {
  test("count a known exercise name, and any other as other", () => {
    expect(demandExerciseName("Cable Face Pulls")).toBe("cable face pull");
    expect(demandExerciseName("Single-arm landmine press")).toBe(
      "single arm landmine press",
    );
    expect(demandExerciseName("90 90 hip switch")).toBe("other");
    expect(demandExerciseName("Cable row 0412 555 010")).toBe("other");
    expect(demandExerciseName("Taylor Reed ACL rehab")).toBe("other");
    expect(demandExerciseName("Knee extension after surgery")).toBe("other");
    expect(demandExerciseName("バンド・プルアパート")).toBe("other");
    // A person's name made only of words that appear in exercise names.
    expect(demandExerciseName("Jack Smith")).toBe("other");
    expect(demandExerciseName("Press Hill")).toBe("other");
    // Catalogue names and aliases count as they are.
    expect(demandExerciseName("Dumbbell RDL")).toBe("dumbbell rdl");
    expect(demandExerciseName("one arm cable row with pause and hold")).toBe(
      "other",
    );
  });
});

describe("guides after switching to the catalogue", () => {
  test("open the catalogue guide for the switched id", () => {
    const settings = withCustom();
    const entry: CatalogueExercise = {
      id: "high-row",
      name: "Rope high row",
      aliases: ["Cable high row"],
      equipment: ["cable-station"],
      load: "cable",
      pattern: "horizontal-pull",
      muscles: ["shoulders"],
      level: "beginner",
      mode: "reps",
      side: false,
      sets: 3,
      min: 12,
      max: 15,
      rest: 75,
    };
    expect(guideExerciseId(settings, highRow.id)).toBe(highRow.id);
    const linked = linkToCatalogue(settings, highRow.id, entry);
    expect(guideExerciseId(linked, highRow.id)).toBe("high-row");
    expect(guideExerciseId(linked, "squat")).toBe("squat");
  });
  test("stop offering a switch once the account holds the most links", () => {
    const settings = withCustom();
    const entry = { ...catalogue[0], name: "Cable high row", aliases: [] };
    const later = [
      {
        ...entry,
        id: "high-row",
        load: "cable" as const,
        equipment: ["cable-station" as const],
        mode: "reps" as const,
        side: false,
      },
    ];
    expect(catalogueLinkFor(settings, highRow.id, later)).toBeDefined();
    const full = {
      ...settings,
      exerciseLinks: Object.fromEntries(
        Array.from({ length: maximumExerciseLinks }, (_, i) => [
          `custom-old-${i}`,
          "squat",
        ]),
      ),
    };
    expect(settingsSchema.safeParse(full).success).toBe(true);
    expect(catalogueLinkFor(full, highRow.id, later)).toBeUndefined();
  });
});

describe("custom exercise limits and progress", () => {
  test("a plan can't take an account past the most custom exercises", () => {
    const many = Array.from({ length: maximumCustomExercises }, (_, i) => ({
      ...highRow,
      id: `custom-move-${i}`,
      name: `Move ${i}`,
    }));
    const settings = settingsSchema.parse({
      ...withCustom(),
      customExercises: many,
      routines: withCustom().routines.map((r) => ({
        ...r,
        exercises: r.exercises.filter((e) => e.id !== highRow.id),
      })),
      dayPlans: {},
    });
    const check = reviewPlan(
      settings,
      storePlan(
        {
          summary: "One more.",
          schedule: [
            "strength",
            "rest",
            "rest",
            "rest",
            "rest",
            "rest",
            "rest",
          ],
          customExercises: [highRow],
          routines: [
            {
              name: "Pull",
              exercises: [{ id: highRow.id, sets: 3, min: 12, max: 15 }],
            },
          ],
        },
        () => crypto.randomUUID(),
      ),
      "2026-11-30",
    );
    expect(check.ok).toBe(false);
    if (!check.ok)
      expect(check.errors[0]?.message).toBe(
        `An account keeps up to ${maximumCustomExercises} custom exercises, and this plan would make ${maximumCustomExercises + 1}. Reuse the account's custom exercises or use catalogue exercises.`,
      );
  });
  test("a workout with a custom exercise and the entry it switched to charts once", () => {
    const squatLike: CustomExercise = {
      ...highRow,
      id: "custom-dumbbell-squat",
      name: "Dumbbell squat",
      load: "dumbbell",
      equipment: ["dumbbells"],
    };
    const settings = withCustom([squatLike]);
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a routine.");
    const started = createWorkout(settings, routine, "2026-11-23", false, []);
    const load = (id: string) => (id === "squat" ? 20 : 10);
    const workout = {
      ...started,
      finishedAt: "2026-11-23T10:00:00.000Z",
      exercises: started.exercises.map((e) => ({
        ...e,
        sets: e.sets.map((set) => ({
          ...set,
          loadKg: load(e.prescription.id),
          value: e.prescription.min,
          right: e.prescription.side ? e.prescription.min : null,
          done: true,
        })),
      })),
    };
    const series = strengthSeries(
      [
        {
          id: crypto.randomUUID(),
          revision: 1,
          updatedAt: "2026-11-23T10:00:00.000Z",
          data: workout,
        },
      ],
      { [squatLike.id]: "squat" },
    );
    const squat = series.find((s) => s.key === "squat:reps:single");
    expect(squat?.points).toEqual([
      {
        date: "2026-11-23",
        workoutId: expect.any(String),
        loadKg: 20,
        value: 8,
      },
    ]);
  });
});

describe("switching only where the recording matches", () => {
  const sideRaise: CustomExercise = {
    ...highRow,
    id: "custom-side-raise",
    name: "Side raise",
    equipment: ["dumbbells"],
    load: "dumbbell",
    pattern: "isolation",
  };
  test("no switch is offered while a routine records it another way", () => {
    const settings = withCustom([sideRaise]);
    expect(catalogueLinkFor(settings, sideRaise.id)?.entry.id).toBe("raise");
    const timed = {
      ...settings,
      routines: settings.routines.map((r) => ({
        ...r,
        exercises: r.exercises.map((e) =>
          e.id === sideRaise.id
            ? { ...e, mode: "seconds" as const, min: 25, max: 35 }
            : e,
        ),
      })),
    };
    expect(catalogueLinkFor(timed, sideRaise.id)).toBeUndefined();
  });
  test("a routine keeps an entry recorded another way beside the switched one", () => {
    const settings = withCustom([sideRaise]);
    const raise = catalogue.find((e) => e.id === "raise");
    if (!raise) throw new Error("Expected the lateral raise.");
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a routine.");
    const timedRaise = {
      ...routine,
      exercises: routine.exercises.map((e) =>
        e.id === "raise" ? { ...e, mode: "seconds" as const } : e,
      ),
    };
    const mixed = {
      ...settings,
      routines: [timedRaise, ...settings.routines.slice(1)],
    };
    // The app doesn't offer the switch while the two would share a history.
    expect(catalogueLinkFor(mixed, sideRaise.id)).toBeUndefined();
    const linked = linkToCatalogue(mixed, sideRaise.id, raise);
    expect(
      linked.routines[0]?.exercises
        .filter((e) => e.id === "raise")
        .map((e) => e.mode),
    ).toEqual(["seconds", "reps"]);
  });
  test("linked results recorded another way don't count for the entry", () => {
    const settings = withCustom([sideRaise]);
    const raise = catalogue.find((e) => e.id === "raise");
    if (!raise) throw new Error("Expected the lateral raise.");
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a routine.");
    const finished = (date: string, at: string, exercises: Exercise[]) => {
      const started = createWorkout(
        settings,
        { ...routine, exercises },
        date,
        false,
        [],
      );
      return {
        id: crypto.randomUUID(),
        revision: 1,
        updatedAt: at,
        data: {
          ...started,
          finishedAt: at,
          exercises: started.exercises.map((e) => ({
            ...e,
            sets: e.sets.map((set) => ({ ...set, loadKg: 8, done: true })),
          })),
        },
      } satisfies RecordEntry;
    };
    const lateral = routine.exercises.find((e) => e.id === "raise");
    if (!lateral) throw new Error("Expected the raise.");
    const history = [
      finished("2026-11-16", "2026-11-16T10:00:00.000Z", [lateral]),
      finished("2026-11-23", "2026-11-23T10:00:00.000Z", [
        {
          ...customPrescription(sideRaise),
          mode: "seconds",
          min: 25,
          max: 35,
        },
      ]),
    ];
    const links = { [sideRaise.id]: "raise" };
    expect(lastExercise(history, "raise", links)?.prescription.id).toBe(
      "raise",
    );
    // A newer timed catalogue result doesn't count for a reps prescription.
    const timedRaise = finished("2026-11-25", "2026-11-25T10:00:00.000Z", [
      { ...lateral, mode: "seconds", min: 20, max: 30 },
    ]);
    const withTimed = [...history, timedRaise];
    expect(lastExercise(withTimed, "raise", links)?.prescription.mode).toBe(
      "seconds",
    );
    const reps = lastExercise(withTimed, "raise", links, lateral);
    expect(reps?.prescription.mode).toBe("reps");
    expect(reps?.sets[0]?.loadKg).toBe(8);
    const next = createWorkout(
      { ...settings, exerciseLinks: links },
      { ...routine, exercises: [lateral] },
      "2026-11-30",
      false,
      withTimed,
    );
    expect(next.exercises[0]?.sets[0]?.loadKg).toBe(8);
    // Progress charts the timed custom results apart from the entry.
    expect(
      strengthSeries(history, links)
        .map((series) => series.key)
        .sort(),
    ).toEqual(["custom-side-raise:seconds:single", "raise:reps:single"]);
  });
});
