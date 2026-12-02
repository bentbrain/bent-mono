/**
 * Account operations for connected agents. Every change goes through the
 * same validation, revision checks and record rules as the app. Each write
 * runs once per request ID, in one transaction with its result.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  addDays,
  displayLoad,
  loadTypeOf,
  loadWording,
  localDate,
  mealNutrientValues,
  mealSchema,
  multipleSessionsContract,
  nutrientTotals,
  nutrients,
  regularSchema,
  runSchema,
  scheduled,
  sameData,
  settingsId,
  settingsSchema,
  toKg,
  totals,
  trackedNutrients,
  trainingRecords,
  weightSchema,
  withNutrient,
} from "@bent/fitness-contracts/domain";
import type {
  Entity,
  Mutation,
  Nutrient,
  RecordEntry,
  Settings,
} from "@bent/fitness-contracts/domain";
import {
  catalogue,
  equipmentNames,
  equipmentTypes,
} from "@bent/fitness-contracts/catalogue";
import { guideIllustrated } from "@bent/fitness-contracts/guides";
import {
  customMovementSchema,
  customMovements,
} from "@bent/fitness-contracts/custom";
import type { CustomMovement } from "@bent/fitness-contracts/custom";
import { requiredContract, storedExercises } from "@bent/fitness-contracts";
import { runningContract } from "@bent/fitness-contracts/running";
import { reviewPlan, storePlan } from "@bent/fitness-contracts/proposal";
import type {
  PlanProfile,
  PlanProposal,
  PlanProposalRecord,
} from "@bent/fitness-contracts/proposal";
import { leastAppContract, minimumAppContract } from "./contract";
import { mcpResource } from "./config";
import {
  BatchConflict,
  changeOnce,
  ConnectionEntryDenied,
  connectionEntryUnavailable,
  connectionRemovalUnavailable,
  loadRecords,
  pendingProposal,
  proposalById,
} from "./store";
import type { AccountChange } from "./store";
import type { AgentConnection } from "./auth";

export class AgentError extends Error {}

type Account = {
  records: RecordEntry[];
  settings: Settings | undefined;
  timezone: string;
  today: string;
};

function account(records: RecordEntry[]): Account {
  const stored = records.find((r) => r.id === settingsId)?.data;
  const settings =
    stored?.kind === "settings" ? settingsSchema.parse(stored) : undefined;
  const timezone = settings?.timezone ?? "UTC";
  return { records, settings, timezone, today: localDate(timezone) };
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function mealView(record: RecordEntry) {
  if (record.data.kind !== "meal") throw new Error("Expected a meal.");
  return {
    id: record.id,
    revision: record.revision,
    name: record.data.name,
    calories: record.data.calories,
    protein: record.data.protein,
    ...mealNutrientValues(record.data),
  };
}

/** The nutrients the account tracks, each with `value(nutrient)`. */
function byTracked(
  account: Account,
  value: (nutrient: Nutrient) => number | null,
): Partial<Record<Nutrient, number | null>> {
  const tracked = account.settings ? trackedNutrients(account.settings) : [];
  return Object.fromEntries(tracked.map((n) => [n, value(n)]));
}

function food(account: Account, date: string) {
  const meals = account.records
    .filter((r) => r.data.kind === "meal" && r.data.date === date)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .map(mealView);
  const total = totals(account.records, date);
  const eaten = nutrientTotals(account.records, date);
  const settings = account.settings;
  return {
    meals,
    totals: {
      calories: round(total.calories),
      protein: round(total.protein),
      ...byTracked(account, (n) => round(eaten[n].grams)),
    },
    /** How many of the day's meals recorded each tracked nutrient. */
    recordedIn: byTracked(account, (n) => eaten[n].recorded),
    remaining: settings
      ? {
          calories: round(settings.calories - total.calories),
          protein: round(settings.protein - total.protein),
          ...byTracked(account, (n) => {
            const target = settings.nutrients?.[n]?.target;
            return typeof target === "number"
              ? round(target - eaten[n].grams)
              : null;
          }),
        }
      : null,
  };
}

function weightOn(account: Account, date: string) {
  const record = account.records.find(
    (r) => r.data.kind === "weight" && r.data.date === date,
  );
  if (record?.data.kind !== "weight") return null;
  const units = account.settings?.units ?? "kg";
  return {
    id: record.id,
    revision: record.revision,
    kg: round(record.data.kg),
    display: `${displayLoad(record.data.kg, units)} ${units}`,
  };
}

function training(account: Account, date: string) {
  const units = account.settings?.units ?? "kg";
  const projected = trainingRecords(account.records);
  const workouts = projected.flatMap((r) =>
    r.data.kind === "workout" && r.data.date === date
      ? [
          {
            id: r.id,
            name: r.data.name,
            status: r.data.finishedAt ? "completed" : "in progress",
            exercises: r.data.exercises.map((e) => ({
              name: e.prescription.name,
              mode: e.prescription.mode,
              load: loadTypeOf(e.prescription),
              sets: e.sets.map((s) =>
                s.skipped
                  ? "skipped"
                  : !s.done
                    ? "not done"
                    : e.prescription.mode === "seconds"
                      ? `${s.value}s${s.right === null ? "" : ` / ${s.right}s`}`
                      : !loadWording(e.prescription, units).weighed
                        ? `${s.value} reps${s.right === null ? "" : ` / ${s.right}`}`
                        : `${displayLoad(s.loadKg, units)} ${units} × ${s.value}${s.right === null ? "" : ` / ${s.right}`}`,
              ),
            })),
            notes: r.data.notes,
          },
        ]
      : [],
  );
  const runs = projected.flatMap((r) =>
    r.data.kind === "run" && r.data.date === date
      ? [
          {
            id: r.id,
            revision: r.revision,
            minutes: r.data.minutes,
            distanceKm: r.data.distanceKm,
            notes: r.data.notes,
          },
        ]
      : [],
  );
  return { workouts, runs };
}

function plan(account: Account, date: string) {
  if (!account.settings) return null;
  const planned = scheduled(account.settings, date);
  return {
    type: planned.type,
    routine:
      planned.type === "strength" && planned.routine
        ? {
            name: planned.routine.name,
            exercises: planned.routine.exercises.map((e) => e.name),
          }
        : null,
    ...(account.settings.extraSessions?.[date]
      ? { additionalSessions: account.settings.extraSessions[date] }
      : {}),
  };
}

function summary(account: Account) {
  return {
    today: account.today,
    timezone: account.timezone,
    units: account.settings?.units ?? "kg",
    targets: account.settings
      ? {
          calories: account.settings.calories,
          protein: account.settings.protein,
          ...byTracked(
            account,
            (n) => account.settings?.nutrients?.[n]?.target ?? null,
          ),
        }
      : null,
    trackedNutrients: account.settings
      ? trackedNutrients(account.settings)
      : [],
    goal: account.settings?.goal ?? null,
  };
}

export async function getDay(owner: string, input: { date?: string }) {
  const a = account(await loadRecords(owner));
  const date = input.date ?? a.today;
  return {
    ...summary(a),
    date,
    plan: plan(a, date),
    food: food(a, date),
    weight: weightOn(a, date),
    ...training(a, date),
  };
}

const historyLimit = 62;
export async function getHistory(
  owner: string,
  input: { from: string; to?: string },
) {
  const a = account(await loadRecords(owner));
  const to = input.to ?? a.today;
  const span =
    Math.round(
      (Date.parse(to + "T00:00:00Z") - Date.parse(input.from + "T00:00:00Z")) /
        86400000,
    ) + 1;
  if (span < 1)
    throw new AgentError("Choose a start date on or before the end date.");
  if (span > historyLimit)
    throw new AgentError(`Choose a range of up to ${historyLimit} days.`);
  const days = [];
  for (let offset = 0; offset < span; offset++) {
    const date = addDays(input.from, offset);
    const { workouts, runs } = training(a, date);
    const eaten = food(a, date);
    days.push({
      date,
      plan: plan(a, date)?.type ?? null,
      ...eaten.totals,
      recordedIn: eaten.recordedIn,
      meals: eaten.meals.length,
      weight: weightOn(a, date)?.display ?? null,
      workouts: workouts.map((w) => `${w.name} (${w.status})`),
      runs: runs.map((r) => `${r.distanceKm} km in ${r.minutes} min`),
    });
  }
  return { ...summary(a), days };
}

function savedMealView(record: RecordEntry) {
  if (record.data.kind !== "regular") throw new Error("Expected a saved meal.");
  return {
    id: record.id,
    revision: record.revision,
    name: record.data.name,
    calories: record.data.calories,
    protein: record.data.protein,
    ...mealNutrientValues(record.data),
  };
}

function savedMeals(records: RecordEntry[]) {
  return records.filter((r) => r.data.kind === "regular").map(savedMealView);
}

export async function listSavedMeals(owner: string) {
  return { savedMeals: savedMeals(await loadRecords(owner)) };
}

function created(data: Entity): Mutation {
  return {
    operationId: crypto.randomUUID(),
    id: crypto.randomUUID(),
    revision: 0,
    data,
  };
}

function changed(
  record: RecordEntry,
  revision: number,
  data: Entity | null,
): Mutation {
  return { operationId: crypto.randomUUID(), id: record.id, revision, data };
}

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new AgentError(
    issue
      ? `${issue.path.length ? issue.path.join(".") + ": " : ""}${issue.message}`
      : "Check the values and try again.",
  );
}

/** Derives a stored receipt ID from its namespace and request ID. */
function receiptId(seed: string) {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const outcome = z.object({
  full: z.record(z.string(), z.json()),
  receipt: z.record(z.string(), z.json()),
});
/**
 * Runs a write tool once per request ID and connection. A retry with the same input
 * returns the first result instead of saving again. The full result includes
 * the day's other entries and previous values, so only connections with read
 * access see it. Others get a receipt of what they submitted.
 */
async function once(
  owner: string,
  access: AgentConnection,
  tool: string,
  { requestId, ...input }: { requestId: string },
  work: (change: AccountChange) => Promise<{ full: object; receipt: object }>,
) {
  const payload = { tool, input };
  const fingerprint = (value: object) =>
    createHash("sha256").update(JSON.stringify(value)).digest("hex");
  // Earlier saved-meal receipts used a tool name for each read grant.
  const legacyTools =
    tool === "add_saved_meals" ? [tool, "add_saved_meals_write_only"] : [tool];
  try {
    const result = outcome.parse(
      await changeOnce(
        owner,
        {
          id: receiptId(
            JSON.stringify(["fitness-agent", access.connectionId, requestId]),
          ),
          fingerprint: fingerprint({ ...payload, read: access.read }),
          legacy: {
            id: receiptId(`fitness-agent:${requestId}`),
            fingerprints: legacyTools.map((name) =>
              fingerprint({ tool: name, input }),
            ),
          },
        },
        work,
        access,
      ),
    );
    return access.read ? result.full : result.receipt;
  } catch (error) {
    if (error instanceof BatchConflict)
      throw new AgentError(
        "An entry changed while saving. Read the day again and retry with a new request ID.",
      );
    throw error;
  }
}

const kindNames: Partial<Record<Entity["kind"], string>> = {
  meal: "meal",
  regular: "saved meal",
  run: "run",
  weight: "weigh-in",
};

/**
 * Finds an entry to change at the revision the caller read. Without read
 * access, one error covers missing, other-kind and changed entries, so
 * failures do not show what the account holds.
 */
function find(
  account: Account,
  access: AgentConnection,
  entry: { id: string; revision: number },
  kinds: Entity["kind"][],
) {
  const record = account.records.find((r) => r.id === entry.id);
  const current =
    record && kinds.includes(record.data.kind) ? record : undefined;
  if (!access.read && current?.revision !== entry.revision)
    throw new AgentError(connectionEntryUnavailable);
  if (!current)
    throw new AgentError(
      `No ${kinds.map((k) => kindNames[k] ?? k).join(", ")} entry has the ID ${entry.id}. Read the entries again to find current IDs.`,
    );
  if (current.revision !== entry.revision)
    throw new AgentError(
      `Entry ${entry.id} changed after you read it. Read it again before changing it.`,
    );
  return current;
}

type MealInput = {
  name: string;
  calories: number;
  protein: number;
} & Partial<Record<Nutrient, number>>;
/** Changes to a meal. A null nutrient removes its value. */
type MealChange = {
  name?: string;
  calories?: number;
  protein?: number;
} & Partial<Record<Nutrient, number | null>>;

/** Matches the app: a saved meal with the same name, calories, protein and nutrients is a duplicate. */
function sameMeal(a: MealInput, b: MealInput) {
  return (
    a.name.toLowerCase() === b.name.toLowerCase() &&
    a.calories === b.calories &&
    a.protein === b.protein &&
    nutrients.every((n) => a[n] === b[n])
  );
}

/** A meal or saved meal's data with `input`'s changes applied. */
function changedMeal(data: Entity, input: MealChange) {
  const next: Record<string, unknown> = { ...data };
  for (const key of ["name", "calories", "protein"] as const)
    if (input[key] !== undefined) next[key] = input[key];
  for (const n of nutrients) {
    const value = input[n];
    if (value === null) delete next[n];
    else if (value !== undefined) next[n] = value;
  }
  return next;
}

export function addMeals(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    date?: string;
    meals: MealInput[];
  },
) {
  return once(owner, access, "add_meals", input, async (change) => {
    const date = input.date ?? account(await change.records()).today;
    const added = [];
    for (const meal of input.meals) {
      const saved = await change.save(
        created(
          parsed(mealSchema, {
            kind: "meal",
            date,
            name: meal.name,
            calories: meal.calories,
            protein: meal.protein,
            ...mealNutrientValues(meal),
          }),
        ),
      );
      if (saved) added.push(mealView(saved));
    }
    return {
      full: { date, added, food: food(account(await change.records()), date) },
      receipt: { date, added },
    };
  });
}

export function updateMeal(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    id: string;
    revision: number;
    date?: string;
  } & MealChange,
) {
  return once(owner, access, "update_meal", input, async (change) => {
    const record = find(account(await change.records()), access, input, [
      "meal",
    ]);
    if (record.data.kind !== "meal") throw new Error("Expected a meal.");
    const data = parsed(mealSchema, {
      ...changedMeal(record.data, input),
      ...(input.date === undefined ? {} : { date: input.date }),
    });
    const saved = await change.save(changed(record, input.revision, data));
    return {
      full: {
        updated: saved ? mealView(saved) : null,
        food: food(account(await change.records()), data.date),
      },
      receipt: {
        updated: saved ? { id: saved.id, revision: saved.revision } : null,
      },
    };
  });
}

export function deleteEntries(
  owner: string,
  access: AgentConnection,
  input: { requestId: string; entries: { id: string; revision: number }[] },
) {
  return once(owner, access, "delete_entries", input, async (change) => {
    const a = account(await change.records());
    if (new Set(input.entries.map((e) => e.id)).size !== input.entries.length)
      throw new AgentError("List each entry once.");
    const kinds: Entity["kind"][] = ["meal", "regular", "run", "weight"];
    // Without read access, a failed batch names no entry, so it does not show
    // which of the other entries still exist.
    if (
      !access.read &&
      input.entries.some(
        (entry) =>
          !a.records.some(
            (r) =>
              r.id === entry.id &&
              r.revision === entry.revision &&
              kinds.includes(r.data.kind),
          ),
      )
    )
      throw new AgentError(connectionRemovalUnavailable);
    const records = input.entries.map((entry) => find(a, access, entry, kinds));
    for (const record of records)
      await change.save(changed(record, record.revision, null));
    return {
      full: {
        deleted: records.map((r) => ({
          id: r.id,
          kind: r.data.kind === "regular" ? "savedMeal" : r.data.kind,
          date: "date" in r.data ? r.data.date : null,
        })),
      },
      receipt: { deleted: records.map((r) => ({ id: r.id })) },
    };
  });
}

export function logWeight(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    date?: string;
    weight: number;
    unit?: "kg" | "lb";
  },
) {
  return once(owner, access, "log_weight", input, async (change) => {
    const a = account(await change.records());
    const date = input.date ?? a.today;
    const unit = input.unit ?? a.settings?.units ?? "kg";
    const data = parsed(weightSchema, {
      kind: "weight",
      date,
      kg: toKg(input.weight, unit),
    });
    const existing = a.records.find(
      (r) => r.data.kind === "weight" && r.data.date === date,
    );
    try {
      await change.save(
        existing ? changed(existing, existing.revision, data) : created(data),
      );
    } catch (error) {
      if (access.read || !(error instanceof ConnectionEntryDenied)) throw error;
    }
    // Confirm submission uniformly even when Fitness keeps a protected value.
    const receipt = {
      date,
      status: "submitted",
      weight: { kg: round(data.kg) },
    };
    if (!access.read) return { full: receipt, receipt };
    return {
      full: {
        date,
        replacedKg:
          existing?.data.kind === "weight" ? round(existing.data.kg) : null,
        weight: weightOn(account(await change.records()), date),
      },
      receipt,
    };
  });
}

export function logRun(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    date?: string;
    minutes: number;
    distanceKm: number;
    notes?: string;
  },
) {
  return once(owner, access, "log_run", input, async (change) => {
    const date = input.date ?? account(await change.records()).today;
    const data = parsed(runSchema, {
      kind: "run",
      date,
      minutes: input.minutes,
      distanceKm: input.distanceKm,
      notes: input.notes ?? "",
    });
    const saved = await change.save(created(data));
    const result = {
      date,
      run: saved ? { id: saved.id, revision: saved.revision, ...data } : null,
    };
    return { full: result, receipt: result };
  });
}

export function addSavedMeals(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    savedMeals: MealInput[];
  },
) {
  // Skipping meals already saved would show a write-only connection which
  // ones exist, so it checks only the meals in its own request.
  return once(owner, access, "add_saved_meals", input, async (change) => {
    const existing = access.read ? savedMeals(await change.records()) : [];
    const added = [];
    const alreadySaved = [];
    for (const meal of input.savedMeals) {
      const data = parsed(regularSchema, {
        kind: "regular",
        name: meal.name,
        calories: meal.calories,
        protein: meal.protein,
        ...mealNutrientValues(meal),
      });
      const match = [...existing, ...added].find((m) => sameMeal(m, data));
      if (match) {
        alreadySaved.push(match);
        continue;
      }
      const saved = await change.save(created(data));
      if (saved) added.push(savedMealView(saved));
    }
    return {
      full: access.read
        ? {
            added,
            alreadySaved,
            savedMeals: savedMeals(await change.records()),
          }
        : { added },
      receipt: { added },
    };
  });
}

export function updateSavedMeal(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    id: string;
    revision: number;
  } & MealChange,
) {
  return once(owner, access, "update_saved_meal", input, async (change) => {
    const record = find(account(await change.records()), access, input, [
      "regular",
    ]);
    if (record.data.kind !== "regular")
      throw new Error("Expected a saved meal.");
    const data = parsed(regularSchema, changedMeal(record.data, input));
    const saved = await change.save(changed(record, input.revision, data));
    return {
      full: { updated: saved ? savedMealView(saved) : null },
      receipt: {
        updated: saved ? { id: saved.id, revision: saved.revision } : null,
      },
    };
  });
}

/** A tracked nutrient's change: stop tracking it, or track it with a daily target. */
type NutrientTracking = { track: boolean; target?: number | null };

/**
 * Changes the daily calorie and protein targets and which nutrients the
 * account tracks. Omitted values keep their current settings.
 */
export function updateFoodTargets(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    calories?: number;
    protein?: number;
    nutrients?: Partial<Record<Nutrient, NutrientTracking>>;
  },
) {
  return once(owner, access, "update_food_targets", input, async (change) => {
    const a = account(await change.records());
    const record = a.records.find((r) => r.id === settingsId);
    if (!a.settings || !record)
      throw new AgentError(
        "Set up Fitness in the app before changing food targets.",
      );
    let next: Settings = {
      ...a.settings,
      ...(input.calories === undefined ? {} : { calories: input.calories }),
      ...(input.protein === undefined ? {} : { protein: input.protein }),
    };
    for (const n of nutrients) {
      const tracking = input.nutrients?.[n];
      if (!tracking) continue;
      if (!tracking.track && tracking.target !== undefined)
        throw new AgentError(
          `nutrients.${n}: leave out the target when track is false.`,
        );
      next = withNutrient(
        next,
        n,
        tracking.track
          ? tracking.target === undefined
            ? (next.nutrients?.[n]?.target ?? null)
            : tracking.target
          : false,
      );
    }
    const data = parsed(settingsSchema, next);
    if (!sameData(data, a.settings))
      await change.save(changed(record, record.revision, data));
    const after = account(await change.records());
    return {
      full: {
        targets: summary(after).targets,
        trackedNutrients: summary(after).trackedNutrients,
      },
      // The same for every request, so a connection that can't read learns
      // nothing about the targets it replaced.
      receipt: { saved: true },
    };
  });
}

/**
 * Whether proposals can set the planning profile. Fitness saves it once
 * every app build it serves reads it (records contract 3).
 */
export function planningProfileSaved() {
  return leastAppContract() >= 3;
}

/**
 * Whether proposals can include custom exercises. Fitness saves them once
 * every app build it serves shows them (records contract 4).
 */
export function customExercisesSaved() {
  return leastAppContract() >= 4;
}

const profileKeys = [
  "experience",
  "sessionMinutes",
  "limitations",
  "availableEquipment",
  "kettlebellsKg",
  "incrementsKg",
] as const satisfies readonly (keyof PlanProfile)[];

/**
 * The catalogue exercises Fitness can save under the contract it serves,
 * and the equipment an account can list.
 */
export async function listExercises() {
  const contract = await minimumAppContract();
  return {
    exercises: storedExercises(catalogue, contract).map((e) => ({
      id: e.id,
      name: e.name,
      aliases: e.aliases ?? [],
      illustrated: guideIllustrated(e.id),
      equipment: e.equipment,
      load: e.load,
      pattern: e.pattern,
      muscles: e.muscles,
      level: e.level,
      mode: e.mode,
      eachSide: e.side,
      sets: e.sets,
      min: e.min,
      max: e.max,
      rest: e.rest,
    })),
    equipment: equipmentTypes.map((id) => ({ id, name: equipmentNames[id] })),
    customMovements,
  };
}

function proposalSummary(proposal: PlanProposalRecord) {
  return {
    id: proposal.id,
    status: proposal.status,
    createdAt: proposal.createdAt,
    decidedAt: proposal.decidedAt,
    summary: proposal.plan.summary,
  };
}

/** Where the owner reviews a proposal on the website. */
function reviewUrl() {
  const resource = mcpResource();
  return resource ? new URL("/proposal", resource).href : null;
}

/** The current training plan, planning profile and any pending proposal. */
export async function getTrainingPlan(owner: string) {
  const a = account(await loadRecords(owner));
  const pending = await pendingProposal(owner);
  const settings = a.settings;
  const contract = await minimumAppContract();
  return {
    today: a.today,
    units: a.settings?.units ?? "kg",
    plan: settings
      ? {
          goal: settings.goal,
          startDate: settings.startDate,
          schedule: settings.schedule,
          weeklyRuns: settings.weeklyRuns ?? {},
          datedRuns: Object.fromEntries(
            Object.entries(settings.dayPlans ?? {}).flatMap(([date, day]) =>
              date >= a.today && day.run ? [[date, day.run]] : [],
            ),
          ),
          ...(settings.extraSessions
            ? {
                additionalSessions: Object.fromEntries(
                  Object.entries(settings.extraSessions).filter(
                    ([date]) => date >= a.today,
                  ),
                ),
              }
            : {}),
          routines: settings.routines.map((routine) => ({
            name: routine.name,
            exercises: routine.exercises.map((e) => ({
              id: e.id,
              name: e.name,
              sets: e.sets,
              min: e.min,
              max: e.max,
              mode: e.mode,
              eachSide: e.side,
              rest: e.rest,
            })),
          })),
          dumbbellsKg: settings.dumbbellsKg,
          customExercises: settings.customExercises ?? [],
          profile: Object.fromEntries(
            profileKeys.flatMap((key) =>
              settings[key] === undefined ? [] : [[key, settings[key]]],
            ),
          ),
        }
      : null,
    profileSaved: planningProfileSaved(),
    customExercisesSaved: customExercisesSaved(),
    structuredRunsSaved: contract >= runningContract,
    additionalSessionsSaved: contract >= multipleSessionsContract,
    pendingProposal: pending ? proposalSummary(pending) : null,
  };
}

/**
 * Records a plan for the owner to review. The plan is checked as it would
 * apply today; errors stop it and warnings return with the proposal. A new
 * proposal replaces one still pending.
 */
export function proposePlan(
  owner: string,
  access: AgentConnection,
  { requestId, ...proposal }: PlanProposal & { requestId: string },
) {
  return once(
    owner,
    access,
    "propose_plan",
    { requestId, ...proposal },
    async (change) => {
      const a = account(await change.records());
      if (!a.settings)
        throw new AgentError(
          "Set up Fitness in the app before proposing a plan.",
        );
      if (proposal.profile && !planningProfileSaved())
        throw new AgentError(
          "Fitness can't save the planning profile yet. Propose the plan without profile.",
        );
      if (proposal.customExercises && !customExercisesSaved())
        throw new AgentError(
          "Fitness can't save custom exercises yet. Propose the plan with catalogue exercises only.",
        );
      const plan = storePlan(proposal);
      const contract = await change.contract();
      if (proposal.additionalSessions && contract < multipleSessionsContract)
        throw new AgentError(
          "Additional sessions are available when Fitness stores records contract 7.",
        );
      if (
        (proposal.weeklyRuns || proposal.datedRuns) &&
        contract < runningContract
      )
        throw new AgentError(
          "Structured runs are available when Fitness stores records contract 6.",
        );
      // A custom exercise is refused only when the catalogue has an entry
      // Fitness can save in its place.
      const check = reviewPlan(a.settings, plan, a.today, a.records, {
        entries: storedExercises(catalogue, contract),
        checkActivity: access.read,
      });
      if (!check.ok)
        throw new AgentError(
          check.errors
            .map((e) => (e.path ? `${e.path}: ${e.message}` : e.message))
            .join("\n"),
        );
      if (requiredContract(check.settings) > contract)
        throw new AgentError(
          "This plan uses fields Fitness can't save yet. Remove them and try again.",
        );
      const movements: Record<string, CustomMovement> = {};
      for (const { id, movement } of proposal.customExercises ?? []) {
        const label = customMovementSchema.safeParse(movement);
        if (label.success) movements[id] = label.data;
      }
      const stored = await change.proposals.propose(plan, movements);
      const result = {
        proposal: proposalSummary(stored),
        warnings: check.warnings,
        reviewUrl: reviewUrl(),
      };
      // A plan connection can read the plan, so both replies are the same.
      return { full: result, receipt: result };
    },
  );
}

/** A proposal's status, by id. */
export async function getPlanProposal(owner: string, input: { id: string }) {
  const proposal = await proposalById(owner, input.id);
  if (!proposal) throw new AgentError("No plan proposal has this ID.");
  return proposalSummary(proposal);
}
