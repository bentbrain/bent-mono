/**
 * Plan proposals: a training plan an assistant suggests and the owner
 * accepts in the app. A proposal names catalogue exercises by id with their
 * sets, ranges and rest, and can include exercises the assistant writes for
 * the account when the catalogue has nothing that fits. Accepting it
 * applies what the proposal specifies, including recurring and dated structured runs.
 */
import { z } from "zod";
import { catalogue, catalogueEntry, equipmentNames } from "./catalogue";
import type { CatalogueExercise } from "./catalogue";
import {
  catalogueMatch,
  isCustomExerciseId,
  normaliseExerciseName,
} from "./custom";
import {
  addDays,
  customExerciseSchema,
  defaultIncrementsKg,
  displayLoad,
  maximumCustomExercises,
  maximumExtraSessions,
  mondayOf,
  scheduled,
  scheduledSessions,
  settingsSchema,
} from "./domain";
import type {
  CustomExercise,
  Exercise,
  ExtraSession,
  RecordEntry,
  Settings,
} from "./domain";
import { checkPlan } from "./plan";
import type { PlanCheck } from "./plan";
import {
  datedRunsSchema,
  runDistanceGoal,
  runStepDetail,
  runTimeline,
  runWeekday,
  structuredRunSchema,
  weeklyRunsSchema,
  weekdays,
} from "./running";
import type { RunTimeline, StructuredRun } from "./running";
import { activityDates, sessionName } from "./week";

const label = z.string().trim().min(1).max(160);
const proposedCustomExerciseSchema = customExerciseSchema.safeExtend({
  movement: z
    .string()
    .optional()
    .describe(
      "A movement code from customMovements in fitness_list_exercises, such as sled-push. Leave it out when none fits.",
    ),
});
function proposalExercisesField<T extends z.ZodType>(exercise: T) {
  return z
    .array(exercise)
    .min(1)
    .max(10)
    .optional()
    .describe(
      "Exercises written for this account, only for movements the catalogue doesn't have. Each has the planning details of a catalogue entry, a starting prescription and a written guide: setup, two to six steps and what to watch for. The app shows them as written by the assistant, without pictures. Use each in a routine. Accepted custom exercises stay in the account, up to 40. An id already in the account rewrites that exercise's guide and keeps its name and how it is recorded; give a different movement its own id.",
    );
}

export const proposedExerciseSchema = z
  .object({
    id: label.describe(
      "A catalogue exercise id, or the id of a custom exercise in customExercises or already in the account",
    ),
    sets: z.number().int().min(1).max(8),
    min: z
      .number()
      .positive()
      .max(600)
      .describe("Fewest reps, or seconds for a timed exercise"),
    max: z
      .number()
      .positive()
      .max(600)
      .describe("Most reps, or seconds for a timed exercise"),
    rest: z
      .number()
      .int()
      .min(15)
      .max(600)
      .optional()
      .describe(
        "Rest between sets in seconds. Defaults to the exercise's own rest.",
      ),
  })
  .strict();
export type ProposedExercise = z.infer<typeof proposedExerciseSchema>;

const proposedRoutine = {
  name: label.describe("Routine name, e.g. 'Lower body'"),
  exercises: z.array(proposedExerciseSchema).min(1).max(15),
};
export const proposedRoutineSchema = z.object(proposedRoutine).strict();

/** The planning profile fields a proposal can set. */
const {
  experience,
  sessionMinutes,
  limitations,
  availableEquipment,
  kettlebellsKg,
  incrementsKg,
} = settingsSchema.shape;
export const planProfileSchema = z.strictObject({
  experience,
  sessionMinutes,
  limitations,
  availableEquipment,
  kettlebellsKg,
  incrementsKg,
});
export type PlanProfile = z.infer<typeof planProfileSchema>;

const proposedRunSession = z.strictObject({
  type: z.literal("run"),
  run: structuredRunSchema,
});
const proposedStrengthSession = z.strictObject({
  type: z.literal("strength"),
  routine: proposedRoutineSchema,
});

function additionalSessionsField<T extends z.ZodType>(session: T) {
  return z
    .record(z.iso.date(), z.array(session).min(1).max(maximumExtraSessions))
    .refine((days) => {
      const count = Object.values(days).reduce(
        (total, runs) => total + runs.length,
        0,
      );
      return count >= 1 && count <= 180;
    }, "Schedule 1 to 180 additional sessions.")
    .optional();
}

const proposalFields = {
  summary: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe(
      "Why this plan suits the owner, in a few sentences. The app shows it with the plan.",
    ),
  goal: label.optional().describe("The training goal in the owner's words"),
  schedule: settingsSchema.shape.schedule
    .optional()
    .describe(
      "The repeating week from Monday to Sunday. Omit to keep the current week. New weekly runs on rest days are added automatically.",
    ),
  weeklyRuns: weeklyRunsSchema
    .optional()
    .describe(
      "Structured runs keyed by weekday name. Use a run day in schedule for each entry. Omit to keep existing weekly run steps.",
    ),
  datedRuns: datedRunsSchema
    .optional()
    .describe(
      "Structured runs keyed by YYYY-MM-DD, on today or future dates without recorded or started activity. Each date overrides the repeating week.",
    ),
  dumbbellsKg: settingsSchema.shape.dumbbellsKg
    .optional()
    .describe("Each dumbbell weight available, in kg"),
  profile: planProfileSchema.optional(),
};

/** A plan as an assistant proposes it. */
export const planProposalSchema = z
  .object({
    ...proposalFields,
    additionalSessions: additionalSessionsField(
      z.discriminatedUnion("type", [
        proposedRunSession,
        proposedStrengthSession,
      ]),
    ).describe(
      "Sessions to add alongside the existing plan, grouped by YYYY-MM-DD. Each date has an array. Use type run with a structured run, or type strength with a named routine and its exercises. Multiple sessions of either type can share a date. Omit schedule and routines to keep the repeating plan and existing strength exercises.",
    ),
    customExercises: proposalExercisesField(proposedCustomExerciseSchema),
    routines: z
      .array(proposedRoutineSchema)
      .min(1)
      .max(8)
      .optional()
      .describe(
        "Omit for a running-only proposal to keep the current strength routines.",
      ),
  })
  .strict();
export type PlanProposal = z.infer<typeof planProposalSchema>;

/** A proposal as Fitness keeps it, with an id for each routine. */
export const storedPlanSchema = z
  .object({
    ...proposalFields,
    additionalSessions: additionalSessionsField(
      z.discriminatedUnion("type", [
        proposedRunSession.extend({ id: z.uuid() }),
        proposedStrengthSession.extend({ id: z.uuid() }),
      ]),
    ),
    customExercises: proposalExercisesField(customExerciseSchema),
    routines: z
      .array(z.object({ ...proposedRoutine, id: z.uuid() }).strict())
      .min(1)
      .max(8)
      .optional(),
  })
  .strict();
export type StoredPlan = z.infer<typeof storedPlanSchema>;

export const proposalStatuses = [
  "pending",
  "accepted",
  "dismissed",
  "replaced",
] as const;
export type ProposalStatus = (typeof proposalStatuses)[number];

export const planProposalRecordSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(proposalStatuses),
    createdAt: z.iso.datetime({ offset: true }),
    decidedAt: z.iso.datetime({ offset: true }).nullable(),
    plan: storedPlanSchema,
  })
  .strict();
export type PlanProposalRecord = z.infer<typeof planProposalRecordSchema>;
export const proposalPageVersion = 2;

/** Gives each proposed routine a new id. */
export function storePlan(
  proposal: PlanProposal,
  newId: () => string = () => crypto.randomUUID(),
): StoredPlan {
  return storedPlanSchema.parse({
    ...proposal,
    ...(proposal.additionalSessions
      ? {
          additionalSessions: Object.fromEntries(
            Object.entries(proposal.additionalSessions).map(
              ([date, sessions]) => [
                date,
                sessions.map((session) => ({ ...session, id: newId() })),
              ],
            ),
          ),
        }
      : {}),
    customExercises: proposal.customExercises?.map((exercise) => {
      const saved = { ...exercise };
      delete saved.movement;
      return saved;
    }),
    routines: proposal.routines?.map((routine) => ({
      ...routine,
      id: newId(),
    })),
  });
}

/**
 * The exercises a proposal's routines can name besides the catalogue: the
 * account's custom exercises, replaced by the proposal's own where they
 * share an id.
 */
export function proposalCustomExercises(
  current: Pick<Settings, "customExercises">,
  plan: Pick<StoredPlan, "customExercises">,
) {
  const library = new Map<string, CustomExercise>();
  for (const item of current.customExercises ?? []) library.set(item.id, item);
  for (const item of plan.customExercises ?? []) library.set(item.id, item);
  return library;
}

/**
 * A proposed exercise as a routine records it, with its name, mode, sides
 * and load type from the catalogue or a custom exercise in `library`.
 */
export function proposedPrescription(
  exercise: ProposedExercise,
  library: ReadonlyMap<string, CustomExercise>,
): Exercise | undefined {
  const entry = catalogueEntry(exercise.id);
  const custom = entry ? undefined : library.get(exercise.id);
  const known = entry ?? custom;
  if (!known) return undefined;
  return {
    id: known.id,
    name: known.name,
    mode: known.mode,
    side: known.side,
    sets: exercise.sets,
    min: exercise.min,
    max: exercise.max,
    rest: exercise.rest ?? known.rest,
    ...(custom ? { load: custom.load } : {}),
  };
}

/**
 * The settings `plan` produces from `current` on `today`. The proposed
 * routines and week get the full plan checks, and the result must be valid
 * settings. Exercises take their name, mode and sides from the catalogue or
 * their custom exercise. A custom exercise the catalogue already covers, one
 * no routine uses, or one that reuses an id, from the account or its
 * recorded workouts in `records`, for a different movement or way of
 * recording is an error. The result keeps every custom exercise the account
 * had, with the proposal's added or rewritten, up to the account's limit.
 *
 * Set `stored` for a proposal saved earlier: the catalogue may have added
 * one of its custom exercises since, and the owner can still accept it and
 * switch to the catalogue entry afterwards. `entries` are the catalogue
 * entries a custom exercise must not repeat, by default the whole catalogue.
 */
export function reviewPlan(
  current: Settings,
  plan: StoredPlan,
  today: string,
  records: readonly RecordEntry[] = [],
  {
    stored = false,
    entries = catalogue,
    checkActivity = true,
  }: {
    stored?: boolean;
    entries?: readonly CatalogueExercise[];
    checkActivity?: boolean;
  } = {},
): PlanCheck {
  const errors: PlanCheck["warnings"] = [];
  const keepRepeating = !plan.routines && !plan.schedule;
  if (
    (!plan.routines || !plan.schedule) &&
    !plan.weeklyRuns &&
    !plan.datedRuns &&
    !plan.additionalSessions
  )
    return {
      ok: false,
      errors: [
        {
          path: "",
          message:
            "Supply the repeating week and routines, structured runs or additional sessions.",
        },
      ],
      warnings: [],
    };
  // Recorded workouts keep the custom exercises they used, so an id stays
  // with its movement after a plan drops its definition. Hidden workouts
  // count too, since History can restore them.
  const recorded = new Map<string, Exercise>();
  for (const { data } of records) {
    const workout =
      data.kind === "workout"
        ? data
        : data.kind === "workoutCorrection"
          ? data.replacement
          : null;
    for (const { prescription } of workout?.exercises ?? [])
      if (isCustomExerciseId(prescription.id))
        recorded.set(prescription.id, prescription);
  }
  const proposed = plan.customExercises ?? [];
  const additionEntries = Object.entries(plan.additionalSessions ?? {});
  const proposedRoutines = [
    ...(plan.routines ?? []),
    ...additionEntries.flatMap(([, sessions]) =>
      sessions.flatMap((session) =>
        session.type === "strength" ? [session.routine] : [],
      ),
    ),
  ];
  const ids = new Set<string>();
  proposed.forEach((custom, c) => {
    const at = `customExercises.${c}`;
    if (ids.has(custom.id))
      errors.push({
        path: `${at}.id`,
        message: `${custom.name}: give each custom exercise its own id.`,
      });
    ids.add(custom.id);
    const linked = current.exerciseLinks?.[custom.id];
    if (linked)
      errors.push({
        path: `${at}.id`,
        message: `${custom.id} was switched to the catalogue's ${linked}. Use ${linked}, or give a new exercise its own id.`,
      });
    // An id names one movement, recorded one way, so dated plans and
    // recorded results that use it keep their meaning.
    const existing =
      current.customExercises?.find((item) => item.id === custom.id) ??
      recorded.get(custom.id);
    if (
      existing &&
      (normaliseExerciseName(existing.name) !==
        normaliseExerciseName(custom.name) ||
        existing.mode !== custom.mode ||
        existing.side !== custom.side ||
        (existing.load ?? "dumbbell") !== custom.load)
    )
      errors.push({
        path: `${at}.id`,
        message: `${custom.id} is ${existing.name} in this account. Keep its name and how it is recorded, or give a new exercise its own id.`,
      });
    if (
      !proposedRoutines.some((routine) =>
        routine.exercises.some((exercise) => exercise.id === custom.id),
      )
    )
      errors.push({
        path: at,
        message: `${custom.name} isn't in any routine. Use it in a routine or leave it out.`,
      });
    const match = stored ? undefined : catalogueMatch(custom, entries);
    if (match)
      errors.push({
        path: at,
        message: `${custom.name} is in the exercise catalogue as ${match.id}. Use that id instead of writing it.`,
      });
  });
  const library = proposalCustomExercises(current, plan);
  const resolveRoutine = (
    routine: z.infer<typeof proposedRoutineSchema>,
    id: string,
    path: string,
  ) => ({
    id,
    name: routine.name,
    exercises: routine.exercises.flatMap((exercise, e) => {
      const prescription = proposedPrescription(exercise, library);
      if (!prescription) {
        errors.push({
          path: `${path}.exercises.${e}.id`,
          message: `${routine.name}: ${exercise.id} is not in the exercise catalogue${isCustomExerciseId(exercise.id) ? " or the custom exercises" : ""}.`,
        });
        return [];
      }
      return [prescription];
    }),
  });
  const routines = plan.routines?.map((routine, r) =>
    resolveRoutine(routine, routine.id, `routines.${r}`),
  );
  const additions = Object.fromEntries(
    additionEntries.map(([date, sessions]) => [
      date,
      sessions.map((session, index): ExtraSession =>
        session.type === "run"
          ? session
          : {
              id: session.id,
              type: "strength",
              routine: resolveRoutine(
                session.routine,
                session.id,
                `additionalSessions.${date}.${index}.routine`,
              ),
            },
      ),
    ]),
  );
  const schedule =
    plan.schedule ??
    current.schedule.map((type, index) => {
      const day = weekdays[index];
      return day && plan.weeklyRuns?.[day] && type === "rest" ? "run" : type;
    });
  // Planning-only connections can propose dates without learning which ones
  // already have activity. The owner's review and acceptance check those dates.
  const occupied = checkActivity ? activityDates(records) : new Set<string>();
  const dated = Object.entries(plan.datedRuns ?? {});
  for (const [date] of dated) {
    if (date < today || occupied.has(date))
      errors.push({
        path: `datedRuns.${date}`,
        message:
          "Choose today or a future day without a started workout or recorded run.",
      });
  }
  for (const [date, sessions] of additionEntries) {
    const path = `additionalSessions.${date}`;
    if (date < today)
      errors.push({ path, message: "Choose today or a future date." });
    if (
      (current.extraSessions?.[date]?.length ?? 0) + sessions.length >
      maximumExtraSessions
    )
      errors.push({
        path,
        message: `A date can have up to ${maximumExtraSessions} added sessions.`,
      });
  }
  for (const [index, day] of weekdays.entries()) {
    if (plan.weeklyRuns?.[day] && schedule[index] !== "run")
      errors.push({
        path: `weeklyRuns.${day}`,
        message: `Set ${day} to run in the repeating week.`,
      });
  }
  if (errors.length) return { ok: false, errors, warnings: [] };
  // A new repeating week replaces moved days from today on. A date with
  // added sessions keeps its whole session list, since the person chose
  // those sessions for that date: its regular slot can hold an added
  // session or mark a removed one.
  const datedPlans = {
    ...Object.fromEntries(
      Object.entries(current.dayPlans ?? {}).filter(
        ([date, day]) =>
          keepRepeating ||
          date < today ||
          day.run !== undefined ||
          occupied.has(date) ||
          Boolean(current.extraSessions?.[date]?.length),
      ),
    ),
    ...Object.fromEntries(
      dated.map(([date, run]) => [date, { type: "run", routine: null, run }]),
    ),
  };
  const weeklyRuns = plan.weeklyRuns ?? current.weeklyRuns;
  // Custom exercises stay in the account once accepted, so their ids keep
  // naming one movement for workouts started or recorded under them.
  const kept = [...library.values()];
  if (kept.length > maximumCustomExercises)
    return {
      ok: false,
      errors: [
        {
          path: "customExercises",
          message: `An account keeps up to ${maximumCustomExercises} custom exercises, and this plan would make ${kept.length}. Reuse the account's custom exercises or use catalogue exercises.`,
        },
      ],
      warnings: [],
    };
  const base: Settings = { ...current };
  delete base.customExercises;
  const candidate = {
    ...base,
    ...plan.profile,
    ...(plan.goal === undefined ? {} : { goal: plan.goal }),
    ...(plan.dumbbellsKg === undefined
      ? {}
      : { dumbbellsKg: plan.dumbbellsKg }),
    ...(kept.length ? { customExercises: kept } : {}),
    schedule,
    ...(weeklyRuns === undefined ? {} : { weeklyRuns }),
    routines: routines ?? current.routines,
    dayPlans: datedPlans,
    ...(plan.additionalSessions
      ? {
          extraSessions: {
            ...current.extraSessions,
            ...Object.fromEntries(
              Object.entries(additions).map(([date, sessions]) => [
                date,
                [...(current.extraSessions?.[date] ?? []), ...sessions],
              ]),
            ),
          },
        }
      : {}),
  };
  // Validate the prescriptions in proposed routines. A running-only edit
  // keeps the account's established strength prescriptions.
  const check = proposedRoutines.length
    ? checkPlan(
        {
          ...candidate,
          dayPlans: {},
          extraSessions: plan.additionalSessions ? additions : undefined,
        },
        [],
        { checkRepeating: plan.routines !== undefined },
      )
    : undefined;
  // checkPlan names added sessions as the settings store them; the proposal
  // calls them additionalSessions.
  const named =
    check &&
    (check.ok
      ? { ...check, warnings: check.warnings.map(proposalPath) }
      : {
          ...check,
          errors: check.errors.map(proposalPath),
          warnings: check.warnings.map(proposalPath),
        });
  if (named && !named.ok) return named;
  const warnings = named?.warnings ?? [];
  const merged = settingsSchema.safeParse(candidate);
  if (!merged.success)
    return {
      ok: false,
      errors: merged.error.issues.map((issue) =>
        proposalPath({
          path: issue.path.map(String).join("."),
          message: issue.message,
        }),
      ),
      warnings,
    };
  return { ok: true, settings: merged.data, warnings };
}

function proposalPath<T extends { path: string }>(result: T): T {
  const [field, ...rest] = result.path.split(".");
  return field === "extraSessions"
    ? { ...result, path: ["additionalSessions", ...rest].join(".") }
    : result;
}

const experienceNames = {
  new: "New to training",
  returning: "Returning to training",
  experienced: "Experienced",
} as const;

export type PlanChange = { label: string; from: string; to: string };

/**
 * Labels for every weight in `values` in the account's units. Weights get
 * the rounded text the app shows, except that distinct weights never share
 * a label: those that would get the full value in the account's units, and
 * in lb also their stored kg when even that matches.
 */
function weightLabels(values: readonly number[], units: Settings["units"]) {
  const distinct = [...new Set(values)];
  const unique = (label: (kg: number) => string) => {
    const counts = new Map<string, number>();
    for (const kg of distinct)
      counts.set(label(kg), (counts.get(label(kg)) ?? 0) + 1);
    return (kg: number) => counts.get(label(kg)) === 1;
  };
  const shown = (kg: number) => String(displayLoad(kg, units));
  const full = (kg: number) => String(units === "lb" ? kg * 2.2046226218 : kg);
  const shownUnique = unique(shown);
  const fullUnique = unique(full);
  return new Map(
    distinct.map((kg) => [
      kg,
      shownUnique(kg)
        ? shown(kg)
        : fullUnique(kg)
          ? full(kg)
          : `${full(kg)} (${String(kg)} kg)`,
    ]),
  );
}

/** Two weight lists as the owner reads them, with every change visible. */
function weightTexts(
  from: readonly number[] | undefined,
  to: readonly number[] | undefined,
  units: Settings["units"],
) {
  const labels = weightLabels([...(from ?? []), ...(to ?? [])], units);
  const text = (values: readonly number[] | undefined) =>
    values?.length
      ? values.map((kg) => labels.get(kg)).join(", ") + ` ${units}`
      : "None";
  return [text(from), text(to)] as const;
}

const sameValues = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Every setting besides the week and routines that accepting `plan` changes
 * on `current`, as it reads now and after, so the owner sees each change
 * before accepting it. Values are compared as stored, not as displayed.
 */
export function planChanges(
  current: Settings,
  plan: StoredPlan,
  accepted?: Settings,
): PlanChange[] {
  const units = current.units;
  const profile = plan.profile ?? {};
  const changes: PlanChange[] = [];
  const add = (label: string, from: string, to: string) =>
    changes.push({ label, from, to });
  if (accepted) {
    const describeRun = (run: StructuredRun | undefined) => {
      if (!run) return "No structured run";
      const total = runDistanceGoal(run);
      return [
        run.name,
        ...(total === undefined ? [] : [`${total / 1000} km total`]),
        run.steps
          .map((step) => `${step.name} ${runStepDetail(step)}`)
          .join(", "),
      ].join(" · ");
    };
    for (const [index, day] of weekdays.entries()) {
      const before =
        current.schedule[index] === "run"
          ? current.weeklyRuns?.[day]
          : undefined;
      const after =
        accepted.schedule[index] === "run"
          ? accepted.weeklyRuns?.[day]
          : undefined;
      if (!sameValues(before, after))
        add(`Every ${day}`, describeRun(before), describeRun(after));
    }
  }
  if (plan.goal !== undefined && plan.goal !== current.goal)
    add("Goal", current.goal, plan.goal);
  const weights = (
    label: string,
    from: number[] | undefined,
    to: number[] | undefined,
  ) => {
    if (to === undefined || sameValues(from ?? [], to)) return;
    const [before, after] = weightTexts(from, to, units);
    add(label, before, after);
  };
  weights("Dumbbells", current.dumbbellsKg, plan.dumbbellsKg);
  if (
    profile.experience !== undefined &&
    profile.experience !== current.experience
  )
    add(
      "Experience",
      current.experience ? experienceNames[current.experience] : "Not set",
      experienceNames[profile.experience],
    );
  if (
    profile.sessionMinutes !== undefined &&
    profile.sessionMinutes !== current.sessionMinutes
  )
    add(
      "Session length",
      current.sessionMinutes ? `${current.sessionMinutes} min` : "Not set",
      `${profile.sessionMinutes} min`,
    );
  if (
    profile.limitations !== undefined &&
    profile.limitations !== current.limitations
  )
    add(
      "Injuries and limits",
      current.limitations || "None",
      profile.limitations || "None",
    );
  if (
    profile.availableEquipment !== undefined &&
    !sameValues(current.availableEquipment, profile.availableEquipment)
  ) {
    const names = (items: Settings["availableEquipment"]) =>
      items?.length
        ? items.map((item) => equipmentNames[item]).join(", ")
        : "None";
    add(
      "Equipment",
      current.availableEquipment
        ? names(current.availableEquipment)
        : "Not set",
      names(profile.availableEquipment),
    );
  }
  weights("Kettlebells", current.kettlebellsKg, profile.kettlebellsKg);
  if (
    profile.incrementsKg !== undefined &&
    (["barbell", "machine", "cable"] as const).some(
      (kind) => current.incrementsKg?.[kind] !== profile.incrementsKg?.[kind],
    )
  ) {
    // A kind without its own step uses the step progression defaults to.
    const before = current.incrementsKg ?? {};
    const after = profile.incrementsKg;
    const texts = (["barbell", "machine", "cable"] as const).map((kind) => {
      const from = before[kind] ?? defaultIncrementsKg[kind];
      const to = after[kind] ?? defaultIncrementsKg[kind];
      const [fromText, toText] = weightTexts([from], [to], units);
      const label = (own: number | undefined, text: string) =>
        own === undefined ? `${kind} default (${text})` : `${kind} ${text}`;
      return [label(before[kind], fromText), label(after[kind], toText)];
    });
    add(
      "Weight steps",
      texts.map(([from]) => from).join(", "),
      texts.map(([, to]) => to).join(", "),
    );
  }
  return changes;
}

/**
 * The planning profile `settings` holds, as labelled rows for display. Only
 * the fields that are set appear; weight steps show the default progression
 * uses for kinds without their own.
 */
export function planningProfile(settings: Settings) {
  const units = settings.units;
  const rows: { label: string; value: string }[] = [];
  if (settings.experience)
    rows.push({
      label: "Experience",
      value: experienceNames[settings.experience],
    });
  if (settings.sessionMinutes)
    rows.push({
      label: "Session length",
      value: `${settings.sessionMinutes} min`,
    });
  if (settings.limitations !== undefined)
    rows.push({
      label: "Injuries and limits",
      value: settings.limitations || "None",
    });
  if (settings.availableEquipment)
    rows.push({
      label: "Equipment",
      value: settings.availableEquipment.length
        ? settings.availableEquipment
            .map((item) => equipmentNames[item])
            .join(", ")
        : "None",
    });
  if (settings.kettlebellsKg)
    rows.push({
      label: "Kettlebells",
      value: weightTexts(settings.kettlebellsKg, [], units)[0],
    });
  if (settings.incrementsKg)
    rows.push({
      label: "Weight steps",
      value: (["barbell", "machine", "cable"] as const)
        .map((kind) => {
          const own = settings.incrementsKg?.[kind];
          const text = weightTexts(
            [own ?? defaultIncrementsKg[kind]],
            [],
            units,
          )[0];
          return own === undefined
            ? `${kind} default (${text})`
            : `${kind} ${text}`;
        })
        .join(", "),
    });
  return rows;
}

export type ProposalWeekday = (typeof weekdays)[number];

export type ProposalWeekDay = {
  date: string;
  weekday: ProposalWeekday;
  type: "strength" | "run" | "rest";
  title: string;
  run?: StructuredRun;
  runSource?: "dated" | "weekly" | "existing";
};

export type ProposalWeekRun = {
  key: string;
  date: string;
  weekday: ProposalWeekday;
  run: StructuredRun;
  /**
   * `dated` and `weekly` runs come from the proposal. An `existing` run is
   * one the current plan keeps on that date, which still counts in the week.
   */
  source: "dated" | "weekly" | "existing";
  timeline: RunTimeline;
  /** The run's size in the schedule's `barMeasure`, when it has one. */
  barValue?: number;
  /** An `existing` run saved for this date only, not a repeating one. */
  oneOff?: boolean;
  /** A session beside the day's regular one, not in its place. */
  additional?: boolean;
  /** What the repeating week normally schedules on this weekday (for dated overrides). */
  replacesLabel?: string;
  alongsideLabels?: string[];
};

/**
 * A run day in the resulting plan with no set steps, such as an Easy run. It
 * counts in the week, but its length is unknown, so the week has no total.
 */
export type ProposalOpenRun = {
  key: string;
  date: string;
  weekday: ProposalWeekday;
  title: string;
  /** Saved for this date only, not repeating. */
  oneOff: boolean;
  /** A session beside the day's regular one, not in its place. */
  additional: boolean;
};

export type ProposalWeekBlock = {
  weekNumber: number;
  monday: string;
  sunday: string;
  gapWeeksBefore: number;
  days: ProposalWeekDay[];
  runs: ProposalWeekRun[];
  openRuns: ProposalOpenRun[];
  totalDistanceMetres?: number;
  distanceEstimated?: boolean;
  totalSeconds?: number;
  secondsEstimated?: boolean;
};

export type ProposalWeeklyRunItem = {
  weekday: ProposalWeekday;
  run?: StructuredRun;
  timeline?: RunTimeline;
  previous?: StructuredRun;
  status: "added" | "updated" | "unchanged" | "removed";
  resultingType: "strength" | "run" | "rest";
  resultingTitle: string;
  firstEffectiveDate?: string;
  delayedByOverrides: boolean;
  startsAfterBlock: boolean;
  overriddenDatesCount: number;
};

export type ProposalRunSchedule = {
  mode:
    | "none"
    | "weekly-only"
    | "dated-compact"
    | "dated-block"
    | "weekly-with-overrides";
  datedRange?: { start: string; end: string; count: number; weekSpan: number };
  weeks: ProposalWeekBlock[];
  /**
   * The one measure every week's bars use: time when every run has a time,
   * otherwise distance when every run has one, otherwise time.
   */
  barMeasure: "seconds" | "metres";
  /** The largest `barValue` in any week, at least 1. */
  barMax: number;
  weekly: ProposalWeeklyRunItem[];
  allWeeklyAfterBlock: boolean;
  handoffDate?: string;
  ongoingWeek: {
    weekday: ProposalWeekday;
    type: "strength" | "run" | "rest";
    title: string;
    run?: StructuredRun;
  }[];
};

function daysBetweenDates(start: string, end: string) {
  const a = Date.parse(`${start}T12:00:00Z`);
  const b = Date.parse(`${end}T12:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function previewSettingsForProposal(
  current: Settings,
  plan: StoredPlan,
  today: string,
  accepted?: Settings,
  records: readonly RecordEntry[] = [],
): Settings {
  if (accepted) return accepted;
  const checked = reviewPlan(current, plan, today, records, {
    stored: true,
    checkActivity: false,
  });
  if (checked.ok) return checked.settings;
  const schedule =
    plan.schedule ??
    current.schedule.map((type, index) => {
      const day = weekdays[index];
      return day && plan.weeklyRuns?.[day] && type === "rest" ? "run" : type;
    });
  const datedPlans = {
    ...(current.dayPlans ?? {}),
    ...Object.fromEntries(
      Object.entries(plan.datedRuns ?? {}).map(([date, run]) => [
        date,
        { type: "run" as const, routine: null, run },
      ]),
    ),
  };
  return {
    ...current,
    schedule,
    ...(plan.weeklyRuns === undefined ? {} : { weeklyRuns: plan.weeklyRuns }),
    dayPlans: datedPlans,
  };
}

function nextWeekdayOnOrAfter(fromDate: string, weekdayIndex: number) {
  const candidate = addDays(mondayOf(fromDate), weekdayIndex);
  return candidate < fromDate ? addDays(candidate, 7) : candidate;
}

function firstUncoveredWeekdayDate(
  preview: Settings,
  weekdayIndex: number,
  fromDate: string,
) {
  let cursor = nextWeekdayOnOrAfter(fromDate, weekdayIndex);
  const overrideDates = Object.keys(preview.dayPlans ?? {}).sort((a, b) =>
    a.localeCompare(b),
  );
  const lastOverride = overrideDates[overrideDates.length - 1];
  const extraWeeks =
    lastOverride && lastOverride >= fromDate
      ? Math.ceil(daysBetweenDates(fromDate, lastOverride) / 7) + 4
      : 0;
  const limit = Math.max(60, extraWeeks);
  for (let week = 0; week < limit; week++) {
    if (!preview.dayPlans?.[cursor]) return cursor;
    cursor = addDays(cursor, 7);
  }
  return undefined;
}

/** Sessions the proposal appends, with the other planned activities on their dates. */
export function proposalAdditions(settings: Settings, plan: StoredPlan) {
  return Object.entries(plan.additionalSessions ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([date, sessions]) => {
      const added = new Set(sessions.map(({ id }) => id));
      const alongsideLabels = scheduledSessions(settings, date)
        .filter(({ id }) => id === undefined || !added.has(id))
        .map(sessionName);
      const { intro } = scheduled(settings, date);
      return sessions.map((session) => ({
        date,
        session,
        alongsideLabels,
        intro,
      }));
    });
}

/**
 * Organises a proposal's dated and repeating runs chronologically against the
 * resulting schedule, so dated overrides and ongoing weekly templates are never
 * presented as doubling up on the same days.
 */
export function proposalRunSchedule(
  current: Settings,
  plan: StoredPlan,
  today: string,
  accepted?: Settings,
  records: readonly RecordEntry[] = [],
): ProposalRunSchedule {
  const preview = previewSettingsForProposal(
    current,
    plan,
    today,
    accepted,
    records,
  );
  const datedEntries = Object.entries(plan.datedRuns ?? {});
  const addedRuns = new Map<string, ProposalWeekRun[]>();
  const proposedIds = new Set<string>();
  for (const { date, session, alongsideLabels } of proposalAdditions(
    preview,
    plan,
  )) {
    proposedIds.add(session.id);
    const weekday = runWeekday(date);
    if (!weekday || session.type !== "run") continue;
    const runs = addedRuns.get(date) ?? [];
    runs.push({
      key: `a:${date}:${session.id}`,
      date,
      weekday,
      run: session.run,
      source: "dated",
      timeline: runTimeline(session.run),
      additional: true,
      alongsideLabels,
    });
    addedRuns.set(date, runs);
  }
  const datedDates = [
    ...new Set([...datedEntries.map(([date]) => date), ...addedRuns.keys()]),
  ].sort((a, b) => a.localeCompare(b));
  const datedCount =
    datedEntries.length +
    [...addedRuns.values()].reduce((count, runs) => count + runs.length, 0);
  const lastDated = datedDates.at(-1);

  const weekly: ProposalWeeklyRunItem[] = [];
  for (const [index, weekday] of weekdays.entries()) {
    const before =
      current.schedule[index] === "run"
        ? current.weeklyRuns?.[weekday]
        : undefined;
    const resultingType = preview.schedule[index] ?? "rest";
    const after =
      resultingType === "run" ? preview.weeklyRuns?.[weekday] : undefined;
    const proposed = plan.weeklyRuns?.[weekday];
    const changed = !sameValues(before, after);
    if (proposed === undefined && !changed) continue;
    const status: ProposalWeeklyRunItem["status"] =
      !after && before
        ? "removed"
        : !before && after
          ? "added"
          : changed
            ? "updated"
            : "unchanged";
    const resultingTitle =
      resultingType === "strength"
        ? "Strength"
        : resultingType === "run"
          ? (after?.name ?? "Easy run")
          : "Rest";
    const nextOccurrence = nextWeekdayOnOrAfter(today, index);
    const firstEffectiveDate = after
      ? firstUncoveredWeekdayDate(preview, index, today)
      : undefined;
    const delayedByOverrides = Boolean(
      after &&
      firstEffectiveDate !== undefined &&
      firstEffectiveDate > nextOccurrence,
    );
    const overriddenDatesCount =
      after && firstEffectiveDate
        ? datedEntries.filter(
            ([date]) =>
              date >= today &&
              date < firstEffectiveDate &&
              runWeekday(date) === weekday,
          ).length
        : 0;
    const startsAfterBlock = Boolean(
      after &&
      lastDated !== undefined &&
      firstEffectiveDate !== undefined &&
      firstEffectiveDate > lastDated,
    );
    weekly.push({
      weekday,
      ...(after ? { run: after, timeline: runTimeline(after) } : {}),
      ...(before ? { previous: before } : {}),
      status,
      resultingType,
      resultingTitle,
      ...(firstEffectiveDate ? { firstEffectiveDate } : {}),
      delayedByOverrides,
      startsAfterBlock,
      overriddenDatesCount,
    });
  }

  const activeWeeklyWeekdays = new Set(
    weekly.filter((item) => item.run !== undefined).map((item) => item.weekday),
  );

  const sortedMondays = [...new Set(datedDates.map(mondayOf))];
  const firstMonday = sortedMondays[0];
  const lastMonday = sortedMondays[sortedMondays.length - 1];

  const weeks: ProposalWeekBlock[] = [];
  let prevMonday: string | undefined;
  for (const monday of sortedMondays) {
    const weekNumber =
      firstMonday === undefined
        ? 1
        : Math.round(daysBetweenDates(firstMonday, monday) / 7) + 1;
    const gapWeeksBefore =
      prevMonday === undefined
        ? 0
        : Math.max(0, Math.round(daysBetweenDates(prevMonday, monday) / 7) - 1);
    prevMonday = monday;

    const days: ProposalWeekDay[] = weekdays.map((weekday, index) => {
      const date = addDays(monday, index);
      const dayPlan = scheduled(preview, date);
      const datedRun = plan.datedRuns?.[date];
      const runSource: ProposalWeekDay["runSource"] = datedRun
        ? "dated"
        : date >= today &&
            dayPlan.type === "run" &&
            dayPlan.run &&
            !preview.dayPlans?.[date] &&
            activeWeeklyWeekdays.has(weekday)
          ? "weekly"
          : dayPlan.type === "run" && dayPlan.run
            ? "existing"
            : undefined;
      return {
        date,
        weekday,
        type: dayPlan.type,
        title: sessionName(dayPlan),
        ...(dayPlan.type === "run" && dayPlan.run ? { run: dayPlan.run } : {}),
        ...(runSource ? { runSource } : {}),
      };
    });

    // Additional runs the current plan already has on a date stay in it.
    const savedExtras = (date: string) =>
      date < today
        ? []
        : (preview.extraSessions?.[date] ?? []).flatMap((session) =>
            session.type === "run" && !proposedIds.has(session.id)
              ? [session]
              : [],
          );
    const runs: ProposalWeekRun[] = days.flatMap((day, index) => {
      const additions = [
        ...(addedRuns.get(day.date) ?? []),
        ...savedExtras(day.date).flatMap((session) =>
          session.run
            ? [
                {
                  key: `e:${day.date}:${session.id}`,
                  date: day.date,
                  weekday: day.weekday,
                  run: session.run,
                  source: "existing" as const,
                  timeline: runTimeline(session.run),
                  oneOff: true,
                  additional: true,
                },
              ]
            : [],
        ),
      ];
      if (
        !day.run ||
        !day.runSource ||
        (day.runSource === "existing" && day.date < today)
      )
        return additions;
      let replacesLabel: string | undefined;
      if (day.runSource === "dated") {
        const repeatingType = preview.schedule[index] ?? "rest";
        // A date already planned differently, such as a moved session,
        // loses that plan, not the repeating week's.
        if (current.dayPlans?.[day.date])
          replacesLabel = sessionName(scheduled(current, day.date));
        else if (repeatingType === "run") {
          const repeatingRun = preview.weeklyRuns?.[day.weekday];
          replacesLabel = repeatingRun
            ? `Every ${day.weekday} (${repeatingRun.name})`
            : `Easy run on ${day.weekday}`;
        } else if (repeatingType === "strength") {
          replacesLabel = `Strength on ${day.weekday}`;
        } else {
          replacesLabel = `Rest on ${day.weekday}`;
        }
      }
      return [
        {
          key: `d:${day.date}`,
          date: day.date,
          weekday: day.weekday,
          run: day.run,
          source: day.runSource,
          timeline: runTimeline(day.run),
          ...(day.runSource === "existing" && preview.dayPlans?.[day.date]
            ? { oneOff: true }
            : {}),
          ...(replacesLabel ? { replacesLabel } : {}),
        },
        ...additions,
      ];
    });

    const openRuns: ProposalOpenRun[] = days.flatMap((day) => [
      ...(day.type === "run" && !day.run && day.date >= today
        ? [
            {
              key: `o:${day.date}`,
              date: day.date,
              weekday: day.weekday,
              title: day.title,
              oneOff: Boolean(preview.dayPlans?.[day.date]),
              additional: false,
            },
          ]
        : []),
      ...savedExtras(day.date).flatMap((session) =>
        session.run
          ? []
          : [
              {
                key: `o:${day.date}:${session.id}`,
                date: day.date,
                weekday: day.weekday,
                title: "Easy run",
                oneOff: true,
                additional: true,
              },
            ],
      ),
    ]);
    // A run without a set length leaves the week's total unknown.
    const allHaveDistance =
      runs.length > 0 &&
      !openRuns.length &&
      runs.every(
        (item) =>
          item.timeline.distanceMetres !== undefined ||
          item.timeline.rawEstimatedDistanceMetres !== undefined ||
          item.timeline.estimatedDistanceMetres !== undefined,
      );
    const distanceEstimated =
      allHaveDistance &&
      runs.some((item) => item.timeline.distanceMetres === undefined);
    const totalDistanceMetres = allHaveDistance
      ? Math.round(
          runs.reduce(
            (sum, item) =>
              sum +
              (item.timeline.distanceMetres ??
                item.timeline.rawEstimatedDistanceMetres ??
                item.timeline.estimatedDistanceMetres ??
                0),
            0,
          ),
        )
      : undefined;
    const allHaveTime =
      runs.length > 0 &&
      !openRuns.length &&
      runs.every(
        (item) =>
          item.timeline.exactSeconds !== undefined ||
          item.timeline.rawEstimatedSeconds !== undefined ||
          item.timeline.estimatedSeconds !== undefined,
      );
    const secondsEstimated =
      allHaveTime &&
      runs.some((item) => item.timeline.exactSeconds === undefined);
    const totalSeconds = allHaveTime
      ? Math.max(
          1,
          Math.round(
            runs.reduce(
              (sum, item) =>
                sum +
                (item.timeline.exactSeconds ??
                  item.timeline.rawEstimatedSeconds ??
                  item.timeline.estimatedSeconds ??
                  0),
              0,
            ),
          ),
        )
      : undefined;

    weeks.push({
      weekNumber,
      monday,
      sunday: addDays(monday, 6),
      gapWeeksBefore,
      days,
      runs,
      openRuns,
      ...(totalDistanceMetres !== undefined
        ? { totalDistanceMetres, distanceEstimated }
        : {}),
      ...(totalSeconds !== undefined ? { totalSeconds, secondsEstimated } : {}),
    });
  }

  const allRuns = weeks.flatMap((week) => week.runs);
  const runSeconds = ({ timeline }: ProposalWeekRun) =>
    timeline.exactSeconds ??
    timeline.rawEstimatedSeconds ??
    timeline.estimatedSeconds;
  const runMetres = ({ timeline }: ProposalWeekRun) =>
    timeline.distanceMetres ??
    timeline.rawEstimatedDistanceMetres ??
    timeline.estimatedDistanceMetres;
  const barMeasure =
    allRuns.every((item) => runSeconds(item) !== undefined) ||
    !allRuns.every((item) => runMetres(item) !== undefined)
      ? "seconds"
      : "metres";
  for (const item of allRuns) {
    const value = barMeasure === "seconds" ? runSeconds(item) : runMetres(item);
    if (value !== undefined) item.barValue = value;
  }
  const barMax = Math.max(1, ...allRuns.map((item) => item.barValue ?? 0));

  const datedRange =
    datedDates[0] && lastDated && firstMonday && lastMonday
      ? {
          start: datedDates[0],
          end: lastDated,
          count: datedCount,
          weekSpan:
            Math.round(daysBetweenDates(firstMonday, lastMonday) / 7) + 1,
        }
      : undefined;

  const activeWeekly = weekly.filter((item) => item.run !== undefined);
  const allWeeklyAfterBlock =
    datedCount > 0 &&
    activeWeekly.length > 0 &&
    activeWeekly.every((item) => item.startsAfterBlock);
  const postBlockDates = activeWeekly
    .filter((item) => item.startsAfterBlock && item.firstEffectiveDate)
    .map((item) => item.firstEffectiveDate!)
    .sort((a, b) => a.localeCompare(b));
  const handoffDate = postBlockDates[0];

  const mode: ProposalRunSchedule["mode"] =
    datedCount === 0 && weekly.length === 0
      ? "none"
      : datedCount === 0
        ? "weekly-only"
        : datedCount <= 3 && weeks.length === 1 && activeWeekly.length > 0
          ? "weekly-with-overrides"
          : datedCount <= 3 && weeks.length === 1 && weekly.length === 0
            ? "dated-compact"
            : "dated-block";

  const ongoingWeek = weekdays.map((weekday, index) => {
    const type = preview.schedule[index] ?? "rest";
    const run = type === "run" ? preview.weeklyRuns?.[weekday] : undefined;
    const title =
      type === "strength"
        ? "Strength"
        : type === "run"
          ? (run?.name ?? "Easy run")
          : "Rest";
    return {
      weekday,
      type,
      title,
      ...(run ? { run } : {}),
    };
  });

  return {
    mode,
    ...(datedRange ? { datedRange } : {}),
    weeks,
    barMeasure,
    barMax,
    weekly,
    allWeeklyAfterBlock,
    ...(handoffDate ? { handoffDate } : {}),
    ongoingWeek,
  };
}
