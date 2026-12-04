/**
 * Account operations for connected agents. Every change goes through the
 * same validation, revision checks and record rules as the app. Each write
 * runs once per request ID, in one transaction with its result.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  addDays,
  completedActivity,
  defaultSettings,
  displayLoad,
  effectivePrescription,
  linkedExerciseId,
  loadTypeOf,
  loadWording,
  localDate,
  matchesSavedMeal,
  mealNutrientValues,
  mealSchema,
  mondayOf,
  multipleSessionsContract,
  nutrientTotals,
  nutrients,
  regularSessionId,
  regularSchema,
  roundedTargetRemaining,
  runSchema,
  scheduled,
  scheduledSessions,
  scheduledSessionsFromStart,
  sessionResults,
  sameData,
  sameMealAmounts,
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
  NutritionProvenance,
  RecordEntry,
  Settings,
} from "@bent/fitness-contracts/domain";
import {
  catalogue,
  catalogueEntry,
  equipmentNames,
  equipmentTypes,
  missingEquipment,
} from "@bent/fitness-contracts/catalogue";
import type { EquipmentType, Muscle } from "@bent/fitness-contracts/catalogue";
import { guideIllustrated } from "@bent/fitness-contracts/guides";
import {
  customMovementSchema,
  customMovements,
} from "@bent/fitness-contracts/custom";
import type { CustomMovement } from "@bent/fitness-contracts/custom";
import {
  appContract,
  requiredContract,
  storedExercises,
} from "@bent/fitness-contracts";
import {
  runningContract,
  speaksOnWatch,
  watchSpeechContract,
  weekdays,
} from "@bent/fitness-contracts/running";
import type { StructuredRun } from "@bent/fitness-contracts/running";
import { dailyWeights, weeklySummary } from "@bent/fitness-contracts/progress";
import { dayInfo, sessionName } from "@bent/fitness-contracts/week";
import {
  proposalAdditions,
  reviewPlan,
  storePlan,
} from "@bent/fitness-contracts/proposal";
import type {
  PlanProfile,
  PlanProposal,
  PlanProposalRecord,
  StoredPlan,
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
  loadServed,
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
    ...(record.data.nutrition ? { nutrition: record.data.nutrition } : {}),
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
  return { meals, ...foodTotals(account, date) };
}

function foodTotals(account: Account, date: string) {
  const total = totals(account.records, date);
  const eaten = nutrientTotals(account.records, date);
  const settings = account.settings;
  return {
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

/**
 * The day's plan. Added sessions carry their run steps or routine only
 * with training plan access, `includeAdditionalDetails`; otherwise their
 * ID, type and name.
 */
function plan(
  account: Account,
  date: string,
  includeAdditionalDetails: boolean,
) {
  if (!account.settings) return null;
  const planned = scheduled(account.settings, date);
  const additional = account.settings.extraSessions?.[date];
  return {
    type: planned.type,
    routine:
      planned.type === "strength" && planned.routine
        ? {
            name: planned.routine.name,
            exercises: planned.routine.exercises.map((e) => e.name),
          }
        : null,
    ...(additional
      ? {
          additionalSessions: includeAdditionalDetails
            ? additional
            : scheduledSessions(account.settings, date).flatMap((session) =>
                session.id
                  ? [
                      {
                        id: session.id,
                        type: session.type,
                        name: sessionName(session),
                      },
                    ]
                  : [],
              ),
        }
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

export const daySection = z.enum([
  "food",
  "plan",
  "weight",
  "workouts",
  "runs",
]);

function proteinNudge(a: Account, date: string) {
  if (!a.settings) return undefined;
  const remaining = roundedTargetRemaining(
    a.settings.protein,
    totals(a.records, date).protein,
  );
  if (remaining <= 0) return undefined;
  const nudge = `${remaining} g protein to go.`;
  if (date < "0000-01-15") return nudge;
  const recent = addDays(date, -14);
  const dinners = new Map<string, number>();
  for (const { data } of a.records) {
    if (
      data.kind === "meal" &&
      data.date >= recent &&
      data.date < date &&
      /\bdinner\b/i.test(data.name)
    )
      dinners.set(data.date, (dinners.get(data.date) ?? 0) + data.protein);
  }
  if (dinners.size < 3) return nudge;
  const average = Math.round(
    [...dinners.values()].reduce((sum, protein) => sum + protein, 0) /
      dinners.size,
  );
  return `${nudge} Meals named dinner averaged ${average} g protein across ${dinners.size} recent days.`;
}

export async function getDay(
  owner: string,
  access: AgentConnection,
  input: {
    date?: string;
    sections?: z.infer<typeof daySection>[];
    view?: "food-summary";
  },
) {
  const a = account(await loadRecords(owner));
  const date = input.date ?? a.today;
  if (input.view === "food-summary") {
    if (input.sections)
      throw new AgentError("Choose the food summary or specific day sections.");
    const { meals, ...nutrition } = food(a, date);
    const nextStep = proteinNudge(a, date);
    return {
      date,
      food: { mealNames: meals.map(({ name }) => name), ...nutrition },
      ...(nextStep ? { nextStep } : {}),
    };
  }
  if (input.sections) {
    const sections = new Set(input.sections);
    const { today, timezone, units, targets, trackedNutrients } = summary(a);
    const activity =
      sections.has("workouts") || sections.has("runs")
        ? training(a, date)
        : null;
    return {
      date,
      today,
      timezone,
      ...(sections.has("food")
        ? { targets, trackedNutrients, food: food(a, date) }
        : {}),
      ...(sections.has("plan") ? { plan: plan(a, date, access.plan) } : {}),
      ...(sections.has("weight") ? { weight: weightOn(a, date) } : {}),
      ...(activity && sections.has("workouts")
        ? { workouts: activity.workouts }
        : {}),
      ...(activity && sections.has("runs") ? { runs: activity.runs } : {}),
      ...(activity || sections.has("weight") ? { units } : {}),
    };
  }
  return {
    ...summary(a),
    date,
    plan: plan(a, date, access.plan),
    food: food(a, date),
    weight: weightOn(a, date),
    ...training(a, date),
  };
}

const historyLimit = 62;
function historySpan(from: string, to: string) {
  const span = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (span < 1)
    throw new AgentError("Choose a start date on or before the end date.");
  if (span > historyLimit)
    throw new AgentError(`Choose a range of up to ${historyLimit} days.`);
  return span;
}

export async function getHistory(
  owner: string,
  input: { from: string; to?: string },
) {
  const a = account(await loadRecords(owner));
  const to = input.to ?? a.today;
  const span = historySpan(input.from, to);
  const days = [];
  for (let offset = 0; offset < span; offset++) {
    const date = addDays(input.from, offset);
    const { workouts, runs } = training(a, date);
    const eaten = food(a, date);
    days.push({
      date,
      plan: plan(a, date, false)?.type ?? null,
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

export async function getProteinSummary(
  owner: string,
  input: { from: string; to?: string },
) {
  const a = account(await loadRecords(owner));
  const to = input.to ?? a.today;
  const days = historySpan(input.from, to);
  const proteinByDay = new Map<string, number>();
  for (const { data } of a.records) {
    if (data.kind === "meal" && data.date >= input.from && data.date <= to)
      proteinByDay.set(
        data.date,
        (proteinByDay.get(data.date) ?? 0) + data.protein,
      );
  }
  const target = a.settings?.protein ?? null;
  return {
    from: input.from,
    to,
    timezone: a.timezone,
    targetGrams: target,
    daysWithMeals: proteinByDay.size,
    daysWithoutMeals: days - proteinByDay.size,
    daysAtTarget:
      target === null
        ? null
        : [...proteinByDay.values()].filter(
            (grams) => roundedTargetRemaining(target, grams) <= 0,
          ).length,
  };
}

function weekStartFor(date: string, weeks = 1) {
  const daysSinceMonday = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
  if (
    date < addDays("0000-01-01", (weeks - 1) * 7 + daysSinceMonday) ||
    date > addDays("9999-12-31", daysSinceMonday - 6)
  )
    throw new AgentError(
      "Choose a date with room for the requested calendar weeks.",
    );
  return mondayOf(date);
}

export async function getWeeklyTraining(
  owner: string,
  input: { date?: string; weeks?: number },
) {
  const a = account(await loadRecords(owner));
  const date = input.date ?? a.today;
  const weeks = input.weeks ?? 1;
  const monday = weekStartFor(date, weeks);
  return {
    timezone: a.timezone,
    planAvailable: Boolean(a.settings),
    weeks: weeklySummary(
      a.settings ?? defaultSettings(date, a.timezone),
      a.records,
      monday,
      weeks,
    ).map((week) =>
      a.settings
        ? week
        : {
            ...week,
            strength: { done: week.strength.done },
            runs: { done: week.runs.done },
          },
    ),
  };
}

export async function getTrends(
  owner: string,
  input: { to?: string; weeks?: number },
) {
  const a = account(await loadRecords(owner));
  const to = input.to ?? a.today;
  const weeks = input.weeks ?? 4;
  if (to > a.today || to < addDays("0000-01-01", weeks * 7 - 1))
    throw new AgentError(
      "Choose an end date up to today with room for the requested weeks.",
    );
  const records = trainingRecords(a.records);
  const weights = dailyWeights(a.records);
  const blocks = Array.from({ length: weeks }, (_, index) => {
    const end = addDays(to, (index - weeks + 1) * 7);
    const from = addDays(end, -6);
    const includes = (date: string) => date >= from && date <= end;
    const samples = weights.filter(({ date }) => includes(date));
    let calories = 0,
      protein = 0,
      workouts = 0,
      strengthSets = 0,
      runs = 0,
      distanceKm = 0,
      minutes = 0;
    const foodDays = new Set<string>();
    for (const { data } of records) {
      if (data.kind === "meal" && includes(data.date)) {
        foodDays.add(data.date);
        calories += data.calories;
        protein += data.protein;
      }
      if (data.kind === "workout" && data.finishedAt && includes(data.date)) {
        workouts++;
        strengthSets += data.exercises.reduce(
          (count, exercise) =>
            count + exercise.sets.filter(({ done }) => done).length,
          0,
        );
      }
      if (data.kind === "run" && includes(data.date)) {
        runs++;
        distanceKm += data.distanceKm;
        minutes += data.minutes;
      }
    }
    return {
      from,
      to: end,
      averageWeightKg: samples.length
        ? round(
            samples.reduce((total, { kg }) => total + kg, 0) / samples.length,
          )
        : null,
      weighIns: samples.length,
      averageCalories: foodDays.size ? round(calories / foodDays.size) : null,
      averageProteinGrams: foodDays.size
        ? round(protein / foodDays.size)
        : null,
      daysWithMeals: foodDays.size,
      training: {
        workouts,
        strengthSets,
        runs,
        distanceKm: round(distanceKm),
        minutes: round(minutes),
      },
    };
  });
  return { timezone: a.timezone, weeks: blocks };
}

function savedMealView(record: RecordEntry) {
  if (record.data.kind !== "regular") throw new Error("Expected a saved meal.");
  return {
    id: record.id,
    revision: record.revision,
    name: record.data.name,
    calories: record.data.calories,
    protein: record.data.protein,
    ...(record.data.nutrition ? { nutrition: record.data.nutrition } : {}),
    ...(record.data.servingGrams !== undefined
      ? { servingGrams: record.data.servingGrams }
      : {}),
    ...mealNutrientValues(record.data),
  };
}

function savedMeals(records: RecordEntry[]) {
  return records.filter((r) => r.data.kind === "regular").map(savedMealView);
}

export async function listSavedMeals(owner: string) {
  return { savedMeals: savedMeals(await loadRecords(owner)) };
}

type DateRange = { from?: string; to?: string };
type PageInput = { limit?: number; cursor?: string };

function dateRange({ from, to }: DateRange) {
  if (from && to && from > to)
    throw new AgentError("Choose a start date on or before the end date.");
  return { from: from ?? null, to: to ?? null };
}

function inRange(date: string, { from, to }: ReturnType<typeof dateRange>) {
  return (from === null || date >= from) && (to === null || date <= to);
}

function searchText(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

function matchName(query: string) {
  const pattern = new RegExp(RegExp.escape(query), "iu");
  return (...values: string[]) =>
    values.some((value) => pattern.test(searchText(value)));
}

const mealSearchFillers = new Set([
  "a",
  "the",
  "my",
  "usual",
  "of",
  "serving",
  "portion",
]);

function mealSearchWords(value: string) {
  return (
    searchText(value)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function withinOneEdit(query: string, candidate: string) {
  if (Math.abs(query.length - candidate.length) > 1) return false;
  const [shorter, longer] =
    query.length <= candidate.length ? [query, candidate] : [candidate, query];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index++;
  return (
    shorter.slice(index + (shorter.length === longer.length ? 1 : 0)) ===
    longer.slice(index + 1)
  );
}

export const pageCursorLimit = 512;
const pageCursor = z.object({
  scope: z.string(),
  key: z.string(),
  hashed: z.boolean().optional(),
});

function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

function encodeCursor(scope: string, key: string) {
  const encode = (cursor: z.infer<typeof pageCursor>) =>
    Buffer.from(JSON.stringify(cursor)).toString("base64url");
  const full = encode({ scope, key });
  return full.length <= pageCursorLimit
    ? full
    : encode({ scope, key: digest(key), hashed: true });
}

/** A cursor marks the last sort key read for the same owner and filters. */
function page<T>(
  rows: { key: string; value: T }[],
  filters: unknown[],
  { limit = 10, cursor }: PageInput,
  order: "ascending" | "descending",
) {
  const scope = digest(JSON.stringify(filters));
  let after: string | undefined;
  if (cursor !== undefined) {
    try {
      const decoded = pageCursor.parse(
        JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
      );
      if (decoded.scope === scope)
        after = decoded.hashed
          ? rows.find(({ key }) => digest(key) === decoded.key)?.key
          : decoded.key;
    } catch {
      // Invalid and out-of-scope cursors use the same recovery message.
    }
    if (after === undefined)
      throw new AgentError(
        "Use a cursor returned for the same search filters, or start again without a cursor.",
      );
  }
  const compare = (left: string, right: string) => {
    const direction = order === "ascending" ? 1 : -1;
    return left < right ? -direction : left > right ? direction : 0;
  };
  const results = rows
    .filter(({ key }) => after === undefined || compare(key, after) > 0)
    .sort((left, right) => compare(left.key, right.key))
    .slice(0, limit + 1);
  const last = results[limit - 1];
  return {
    items: results.slice(0, limit).map(({ value }) => value),
    ...(last && results.length > limit
      ? { nextCursor: encodeCursor(scope, last.key) }
      : {}),
  };
}

export async function searchMeals(
  owner: string,
  input: PageInput &
    DateRange & {
      source?: "logged" | "saved";
      query: string;
      match?: "similar";
    },
) {
  const { source = "logged" } = input;
  const query = searchText(input.query);
  const matches = matchName(query);
  const range = dateRange(input);
  if (source === "saved" && (range.from || range.to))
    throw new AgentError("Use dates when searching logged meals.");
  if (input.match && source !== "saved")
    throw new AgentError("Use similar matching with saved meals.");
  const words = input.match
    ? mealSearchWords(query).filter((word) => !mealSearchFillers.has(word))
    : [];
  const records = await loadRecords(owner);
  const rows = records.flatMap((record) => {
    const { id, data } = record;
    if (source === "saved" && data.kind === "regular") {
      const literal = matches(data.name);
      const nameWords =
        literal || !words.length ? [] : mealSearchWords(data.name);
      const similar =
        nameWords.length > 0 &&
        words.every((word) =>
          nameWords.some(
            (candidate) =>
              candidate.includes(word) ||
              (word.length >= 4 && withinOneEdit(word, candidate)),
          ),
        );
      if (!literal && !similar) return [];
      const rank = input.match ? (literal ? "1:" : "0:") : "";
      return [
        {
          key: `${rank}${record.updatedAt}:${id}`,
          value: savedMealView(record),
        },
      ];
    }
    if (
      source === "logged" &&
      data.kind === "meal" &&
      inRange(data.date, range) &&
      matches(data.name)
    )
      return [
        {
          key: `${data.date}:${id}`,
          value: { date: data.date, ...mealView(record) },
        },
      ];
    return [];
  });
  const { items: meals, ...pagination } = page(
    rows,
    [
      owner,
      "meals",
      source,
      query,
      range,
      ...(input.match ? [input.match] : []),
    ],
    input,
    "descending",
  );
  return {
    source,
    ...(source === "logged" ? range : {}),
    meals,
    ...pagination,
  };
}

/** The UTC timestamp without trailing fractional zeros or the Z suffix. */
function workoutTimeKey(timestamp: string) {
  const decimal = timestamp.indexOf(".");
  let end = timestamp.length - 1;
  if (decimal !== -1) {
    while (timestamp[end - 1] === "0") end--;
    if (end === decimal + 1) end--;
  }
  return timestamp.slice(0, end);
}

export async function searchWorkouts(
  owner: string,
  input: PageInput &
    DateRange & {
      name?: string;
      exercise?: string;
      exerciseId?: string;
      includeSets?: boolean;
    },
) {
  const { exerciseId, includeSets = false } = input;
  const exerciseName = searchText(input.exercise ?? "");
  const name = searchText(input.name ?? "");
  const matchesExercise = matchName(exerciseName);
  const matchesWorkout = matchName(name);
  const hasExercise = Boolean(exerciseId || exerciseName);
  if (includeSets && !hasExercise)
    throw new AgentError("Name an exercise or give its ID to include sets.");
  const range = dateRange(input);
  const a = account(await loadRecords(owner));
  const links = a.settings?.exerciseLinks;
  const rows = trainingRecords(a.records).flatMap(({ id, data }) => {
    if (
      data.kind !== "workout" ||
      !data.finishedAt ||
      !inRange(data.date, range) ||
      !matchesWorkout(data.name)
    )
      return [];
    const exercises = hasExercise
      ? data.exercises.flatMap(({ prescription, sets }) => {
          const canonicalId = linkedExerciseId(prescription, links);
          const entry = catalogueEntry(canonicalId);
          if (
            (exerciseId &&
              exerciseId !== canonicalId &&
              exerciseId !== prescription.id) ||
            !matchesExercise(
              prescription.name,
              entry?.name ?? "",
              ...(entry?.aliases ?? []),
            ) ||
            !sets.some((set) => set.done)
          )
            return [];
          return [
            {
              id: canonicalId,
              name: prescription.name,
              mode: prescription.mode,
              load: loadTypeOf(prescription),
              ...(includeSets
                ? {
                    sets: sets.map(({ loadKg, value, right, done }) =>
                      done
                        ? {
                            status: "done",
                            loadKg,
                            value,
                            ...(prescription.side ? { right } : {}),
                          }
                        : { status: "skipped" },
                    ),
                  }
                : {}),
            },
          ];
        })
      : [];
    if (hasExercise && exercises.length === 0) return [];
    return [
      {
        // The separator sorts before the decimal point and digits, so a shorter fraction sorts first.
        key: `${data.date}:${workoutTimeKey(data.finishedAt)}!${id}`,
        value: {
          date: data.date,
          id,
          name: data.name,
          ...(hasExercise ? { exercises } : {}),
        },
      },
    ];
  });
  const { items: workouts, ...pagination } = page(
    rows,
    [owner, "workouts", range, name, exerciseName, exerciseId, includeSets],
    input,
    "descending",
  );
  return { ...range, workouts, ...pagination };
}

export async function listSchedule(
  owner: string,
  access: AgentConnection,
  input: PageInput &
    DateRange & {
      type?: "strength" | "run";
      status?: "planned" | "done" | "missed";
      includeDetails?: boolean;
    },
) {
  const { type, status, includeDetails = false } = input;
  if (includeDetails && !access.plan)
    throw new AgentError(
      "Session details require training plan access. List sessions without includeDetails, or reconnect with training plan access.",
    );
  const a = account(await loadRecords(owner));
  const from = input.from ?? a.today;
  const to =
    input.to ?? (from > "9999-12-25" ? "9999-12-31" : addDays(from, 6));
  const span = historySpan(from, to);
  const settings = a.settings;
  if (!settings) return { from, to, timezone: a.timezone, sessions: [] };
  const settingsRevision = a.records.find(
    ({ id }) => id === settingsId,
  )?.revision;
  const activity = completedActivity(a.records);
  const rows = Array.from({ length: span }, (_, offset) => {
    const date = addDays(from, offset);
    const plans = scheduledSessionsFromStart(settings, date);
    return dayInfo(settings, activity, date, a.today, plans).sessions.flatMap(
      ({ plan, state, name }, index) => {
        if ((type && plan.type !== type) || (status && state !== status))
          return [];
        return [
          {
            key: `${date}:${String(index).padStart(3, "0")}`,
            value: {
              date,
              id: plan.id ?? regularSessionId,
              name,
              type: plan.type,
              status: state,
              ...(includeDetails && plan.type === "run" && plan.run
                ? { run: plan.run }
                : {}),
              ...(includeDetails && plan.type === "strength" && plan.routine
                ? {
                    routine: {
                      ...plan.routine,
                      exercises: plan.routine.exercises.map((exercise) =>
                        effectivePrescription(exercise, plan.intro),
                      ),
                    },
                  }
                : {}),
            },
          },
        ];
      },
    );
  }).flat();
  const { items: sessions, ...pagination } = page(
    rows,
    [
      owner,
      "schedule",
      from,
      to,
      type,
      status,
      includeDetails,
      settingsRevision,
    ],
    input,
    "ascending",
  );
  return { from, to, timezone: a.timezone, sessions, ...pagination };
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
 * returns the first result instead of saving again, for `receiptRetentionDays`,
 * or at any time for a plan proposal; later, it fails and saves nothing. The full result includes
 * the day's other entries and previous values, so only connections with read
 * access see it. Others get a receipt of what they submitted.
 */
async function once(
  owner: string,
  access: AgentConnection,
  tool: string,
  { requestId, ...input }: { requestId: string },
  work: (change: AccountChange) => Promise<{
    full: object;
    receipt: object;
    undoEntries?: { id: string; revision: number }[];
  }>,
) {
  // An exact retry of a proposal gets its ID and review link at any time.
  const keep = tool === "propose_plan";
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
            JSON.stringify([
              "fitness-agent",
              access.requestScope ?? access.connectionId,
              requestId,
            ]),
          ),
          // The connection is part of the change, so a retry from another
          // grant of the same application, or from an earlier release,
          // fails instead of repeating or returning it.
          fingerprint: fingerprint({
            ...payload,
            read: access.read,
            connection: access.connectionId,
          }),
          // Receipts saved before they recorded the connection. An API key
          // is its own connection, so its exact retry gets the first result.
          // An OAuth receipt could come from another grant of the
          // application, so the retry fails without returning it.
          earlier: {
            fingerprint: fingerprint({ ...payload, read: access.read }),
            replay: access.requestScope === undefined,
          },
          legacy: {
            id: receiptId(`fitness-agent:${requestId}`),
            fingerprints: legacyTools.map((name) =>
              fingerprint({ tool: name, input }),
            ),
          },
          keep,
        },
        async (change) => {
          const { undoEntries, ...produced } = await work(change);
          // The fingerprint includes read access, so a retry reads the same
          // half. The other half stays an empty object, which releases
          // before this one also read.
          const result = {
            ...(access.read
              ? { full: produced.full, receipt: {} }
              : { full: {}, receipt: produced.receipt }),
            ...(keep ? { keep } : {}),
          };
          return undoEntries?.length
            ? {
                ...result,
                undo: {
                  connectionId: access.connectionId,
                  entries: undoEntries,
                },
              }
            : result;
        },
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
  nutrition?: NutritionProvenance;
} & Partial<Record<Nutrient, number>>;
type SavedMealInput = MealInput & { servingGrams?: number };
type SavedMealReference = {
  savedMealId: string;
  revision?: number;
  quantity?: number;
  grams?: number;
  portion?: { grams: number; servingGrams: number };
};
type LoggedMealReference = { loggedMealId: string; revision?: number };
/** Changes to a meal. A null nutrient removes its value. */
type MealChange = {
  name?: string;
  calories?: number;
  protein?: number;
  nutrition?: NutritionProvenance | null;
} & Partial<Record<Nutrient, number | null>>;

/** Matches the app: a saved meal with the same name, calories, protein and nutrients is a duplicate. */
function mealSaveSuggestions(
  a: Account,
  date: string,
  added: ReturnType<typeof mealView>[],
) {
  const addedIds = new Set(added.map(({ id }) => id));
  const suggestions: { mealId: string; loggedDays: number }[] = [];
  for (const [index, meal] of added.entries()) {
    if (added.slice(0, index).some((earlier) => sameMealAmounts(earlier, meal)))
      continue;
    const dates = new Set<string>();
    let alreadySaved = false;
    for (const { id, data } of a.records) {
      if (data.kind === "regular" && sameMealAmounts(data, meal))
        alreadySaved = true;
      if (
        data.kind === "meal" &&
        !addedIds.has(id) &&
        sameMealAmounts(data, meal)
      )
        dates.add(data.date);
    }
    if (!alreadySaved && dates.size === 2 && !dates.has(date))
      suggestions.push({ mealId: meal.id, loggedDays: 3 });
  }
  return suggestions;
}

/** A meal or saved meal's data with `input`'s changes applied. */
function changedMeal(
  data: Extract<Entity, { kind: "meal" | "regular" }>,
  input: MealChange,
) {
  const next: Record<string, unknown> = { ...data };
  for (const key of ["name", "calories", "protein"] as const)
    if (input[key] !== undefined) next[key] = input[key];
  for (const n of nutrients) {
    const value = input[n];
    if (value === null) delete next[n];
    else if (value !== undefined) next[n] = value;
  }
  if (input.nutrition) next.nutrition = input.nutrition;
  else if (
    input.nutrition === null ||
    next.calories !== data.calories ||
    next.protein !== data.protein ||
    nutrients.some((key) => next[key] !== data[key])
  )
    delete next.nutrition;
  return next;
}

export function addMeals(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    date?: string;
    meals: (MealInput | SavedMealReference | LoggedMealReference)[];
    response?: "compact";
    verbose?: boolean;
  },
) {
  return once(owner, access, "add_meals", input, async (change) => {
    if (input.verbose && input.response === "compact")
      throw new AgentError("Choose verbose or compact meal totals.");
    const references = input.meals.some(
      (meal) => "savedMealId" in meal || "loggedMealId" in meal,
    );
    if (references && !access.read)
      throw new AgentError("Read access is required to log a meal by ID.");
    const records = references || !input.date ? await change.records() : [];
    const date = input.date ?? account(records).today;
    const added = [];
    for (const item of input.meals) {
      let meal: MealInput;
      if ("loggedMealId" in item) {
        const source = records.find(
          ({ id, data }) => id === item.loggedMealId && data.kind === "meal",
        );
        if (source?.data.kind !== "meal")
          throw new AgentError(
            "No logged meal has this ID. Read the original day again.",
          );
        if (item.revision !== undefined && item.revision !== source.revision)
          throw new AgentError(
            "The logged meal changed. Read it again before copying.",
          );
        meal = source.data;
      } else if ("savedMealId" in item) {
        const source = records.find(
          ({ id, data }) => id === item.savedMealId && data.kind === "regular",
        );
        if (source?.data.kind !== "regular")
          throw new AgentError(
            "No saved meal has this ID. Search your saved meals again.",
          );
        if (item.revision !== undefined && item.revision !== source.revision)
          throw new AgentError(
            "The saved meal changed. Read it again before logging.",
          );
        const portion =
          item.grams === undefined
            ? item.portion
            : { grams: item.grams, servingGrams: source.data.servingGrams };
        let quantity = item.quantity ?? 1;
        if (portion) {
          if (portion.servingGrams === undefined)
            throw new AgentError(
              "This saved meal has no serving weight. Supply both weights in portion or set its servingGrams.",
            );
          quantity = portion.grams / portion.servingGrams;
        }
        const scale = (amount: number) =>
          quantity === 1 ? amount : round(amount * quantity);
        const { name, calories, protein } = source.data;
        meal = {
          name,
          calories: scale(calories),
          protein: scale(protein),
          nutrition: source.data.nutrition,
        };
        for (const nutrient of nutrients) {
          const amount = source.data[nutrient];
          if (amount !== undefined) meal[nutrient] = scale(amount);
        }
      } else {
        meal = item;
      }
      const saved = await change.save(
        created(
          parsed(mealSchema, {
            kind: "meal",
            date,
            name: meal.name,
            calories: meal.calories,
            protein: meal.protein,
            nutrition: meal.nutrition,
            ...mealNutrientValues(meal),
          }),
        ),
      );
      if (saved) added.push(mealView(saved));
    }
    const receipt = { date, added };
    const undoEntries = added.map(({ id, revision }) => ({ id, revision }));
    if (!access.read) return { full: receipt, receipt, undoEntries };
    const current = account(await change.records());
    const saveSuggestions = mealSaveSuggestions(current, date, added);
    return {
      full: {
        date,
        added,
        food: input.verbose ? food(current, date) : foodTotals(current, date),
        ...(saveSuggestions.length ? { saveSuggestions } : {}),
      },
      receipt,
      undoEntries,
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
    // An unchanged entry keeps its revision. A write-only connection still
    // saves, so the reply doesn't reveal whether the entry is its own.
    const saved =
      access.read && sameData(data, record.data)
        ? record
        : await change.save(changed(record, input.revision, data));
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

export function undoLastAddition(
  owner: string,
  access: AgentConnection,
  input: { requestId: string },
) {
  return once(owner, access, "undo_last_addition", input, async (change) => {
    const batch = await change.latestUndo();
    if (!batch || batch.undone)
      throw new AgentError(
        "There is no recent addition from this connection to undo.",
      );
    const a = account(await change.records());
    const records = batch.entries.map((entry) =>
      find(a, access, entry, ["meal", "regular", "run"]),
    );
    for (const record of records)
      await change.save(changed(record, record.revision, null));
    await change.markUndone(batch.id);
    const result = { removed: records.map(({ id }) => id) };
    return { full: result, receipt: result };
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

export async function logRun(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    date?: string;
    minutes: number;
    distanceKm: number;
    notes?: string;
    planSessionId?: string;
  },
) {
  const outcome = await once(
    owner,
    access,
    "log_run",
    input,
    async (change) => {
      if (input.planSessionId && !access.read)
        throw new AgentError("Read access is required to link a planned run.");
      if (
        input.planSessionId &&
        (await change.contract()) < multipleSessionsContract
      )
        throw new AgentError(
          "Linking a run to a planned session is available when Fitness stores records contract 7. Log the run without planSessionId.",
        );
      const a =
        !input.date || input.planSessionId
          ? account(await change.records())
          : null;
      const date = input.date ?? a?.today;
      const plans =
        input.planSessionId && date && a?.settings
          ? scheduledSessionsFromStart(a.settings, date)
          : [];
      const session = plans.find(
        ({ id }) => (id ?? regularSessionId) === input.planSessionId,
      );
      if (input.planSessionId && session?.type !== "run")
        throw new AgentError("Choose a scheduled run on that date.");
      if (
        session &&
        a &&
        date &&
        sessionResults(plans, completedActivity(a.records).get(date)).has(
          session.id,
        )
      )
        throw new AgentError(
          "This planned session already has a result. Read the schedule again.",
        );
      const data = parsed(runSchema, {
        kind: "run",
        date,
        minutes: input.minutes,
        distanceKm: input.distanceKm,
        notes: input.notes ?? "",
        ...(input.planSessionId ? { planSessionId: input.planSessionId } : {}),
      });
      const saved = await change.save(created(data));
      const result = {
        date,
        run: saved ? { id: saved.id, revision: saved.revision, ...data } : null,
      };
      const pace =
        session && access.plan ? paceComparison(data, session.run) : null;
      return {
        full: { ...result, ...(pace ? { pace } : {}) },
        receipt: result,
        undoEntries: saved ? [{ id: saved.id, revision: saved.revision }] : [],
      };
    },
  );
  const { pace, ...receipt } = outcome;
  return access.plan || pace === undefined ? outcome : receipt;
}

function paceComparison(
  result: { minutes: number; distanceKm: number },
  plan?: StructuredRun,
) {
  if (!result.distanceKm) return null;
  const actual = (result.minutes * 60) / result.distanceKm;
  if (!Number.isFinite(actual)) return null;
  const actualSecondsPerKm = Number(actual.toFixed(2));
  const target = plan?.steps[0]?.pace;
  if (
    !target ||
    !plan?.steps.every(
      ({ pace }) => pace?.fast === target.fast && pace.slow === target.slow,
    )
  )
    return { actualSecondsPerKm, target: null, comparison: null };
  return {
    actualSecondsPerKm,
    target,
    comparison:
      actualSecondsPerKm < target.fast
        ? "too-fast"
        : actualSecondsPerKm > target.slow
          ? "too-slow"
          : "in-range",
  };
}

export async function reviewRuns(owner: string, input: { date?: string }) {
  const a = account(await loadRecords(owner));
  const date = input.date ?? a.today;
  const monday = weekStartFor(date);
  const settings = a.settings;
  const activity = completedActivity(a.records);
  const runs = Array.from({ length: 7 }, (_, offset) => {
    const day = addDays(monday, offset);
    if (!settings) return [];
    const plans = scheduledSessionsFromStart(settings, day);
    const matches = sessionResults(plans, activity.get(day));
    return plans.flatMap((plan) => {
      const id = matches.get(plan.id);
      const record = id
        ? a.records.find((record) => record.id === id)
        : undefined;
      if (plan.type !== "run" || record?.data.kind !== "run") return [];
      const pace = paceComparison(record.data, plan.run);
      return [
        {
          date: day,
          name: sessionName(plan),
          distanceKm: record.data.distanceKm,
          minutes: record.data.minutes,
          pace,
        },
      ];
    });
  }).flat();
  return {
    monday,
    runs,
    easyRunsTooFast: runs.filter(
      ({ name, pace }) =>
        /^easy\b/i.test(name) && pace?.comparison === "too-fast",
    ).length,
  };
}

export function addSavedMeals(
  owner: string,
  access: AgentConnection,
  input: {
    requestId: string;
    savedMeals: SavedMealInput[];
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
        nutrition: meal.nutrition,
        servingGrams: meal.servingGrams,
        ...mealNutrientValues(meal),
      });
      const match = [...existing, ...added].find((meal) =>
        matchesSavedMeal(meal, data),
      );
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
      undoEntries: added.map(({ id, revision }) => ({ id, revision })),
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
    servingGrams?: number | null;
  } & MealChange,
) {
  return once(owner, access, "update_saved_meal", input, async (change) => {
    const record = find(account(await change.records()), access, input, [
      "regular",
    ]);
    if (record.data.kind !== "regular")
      throw new Error("Expected a saved meal.");
    const next = changedMeal(record.data, input);
    if (input.servingGrams === null) delete next.servingGrams;
    else if (input.servingGrams !== undefined)
      next.servingGrams = input.servingGrams;
    if (
      !input.nutrition &&
      record.data.servingGrams !== undefined &&
      record.data.servingGrams !== next.servingGrams
    )
      delete next.nutrition;
    const data = parsed(regularSchema, next);
    const saved =
      access.read && sameData(data, record.data)
        ? record
        : await change.save(changed(record, input.revision, data));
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
 * Sets whether Apple Watch speaks run cues that iPhone can't play through
 * headphones. Fitness saves the choice once every app build it serves reads
 * it (records contract 9).
 */
export function updateRunCues(
  owner: string,
  access: AgentConnection,
  input: { requestId: string; speakOnWatch: boolean },
) {
  return once(owner, access, "update_run_cues", input, async (change) => {
    if ((await minimumAppContract()) < watchSpeechContract)
      throw new AgentError(
        "Fitness can't save this choice yet. Change it after the next bent Fitness update.",
      );
    const a = account(await change.records());
    const record = a.records.find((r) => r.id === settingsId);
    if (!a.settings || !record)
      throw new AgentError(
        "Set up Fitness in the app before changing run cues.",
      );
    const data = parsed(settingsSchema, {
      ...a.settings,
      watchSpeech: input.speakOnWatch,
    });
    if (!sameData(data, a.settings))
      await change.save(changed(record, record.revision, data));
    // The receipt echoes only the submitted choice.
    const runCues = { speakOnWatch: input.speakOnWatch };
    return { full: { runCues }, receipt: { saved: true, runCues } };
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
export async function listExercises(input: {
  query?: string;
  equipment?: EquipmentType;
  availableEquipment?: EquipmentType[];
  muscle?: Muscle;
  includeOptions?: boolean;
}) {
  const contract = await minimumAppContract();
  const matches = matchName(searchText(input.query ?? ""));
  return {
    exercises: storedExercises(catalogue, contract)
      .filter(
        (e) =>
          (!input.equipment || e.equipment.includes(input.equipment)) &&
          (!input.availableEquipment ||
            missingEquipment(e, input.availableEquipment).length === 0) &&
          (!input.muscle || e.muscles.includes(input.muscle)) &&
          matches(e.id, e.name, ...(e.aliases ?? [])),
      )
      .map((e) => ({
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
    ...(input.includeOptions !== false
      ? {
          equipment: equipmentTypes.map((id) => ({
            id,
            name: equipmentNames[id],
          })),
          customMovements,
        }
      : {}),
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
    runCues: settings ? { speakOnWatch: speaksOnWatch(settings) } : null,
    runCuesSaved: contract >= watchSpeechContract,
    structuredRunsSaved: contract >= runningContract,
    additionalSessionsSaved: contract >= multipleSessionsContract,
    pendingProposal: pending ? proposalSummary(pending) : null,
  };
}

function checkProposal(
  a: Account,
  plan: StoredPlan,
  contract: number,
  access: AgentConnection,
  stored = false,
) {
  if (!a.settings)
    throw new AgentError("Set up Fitness in the app before proposing a plan.");
  if (!stored && plan.profile && !planningProfileSaved())
    throw new AgentError(
      "Fitness can't save the planning profile yet. Propose the plan without profile.",
    );
  if (!stored && plan.customExercises && !customExercisesSaved())
    throw new AgentError(
      "Fitness can't save custom exercises yet. Propose the plan with catalogue exercises only.",
    );
  if (plan.additionalSessions && contract < multipleSessionsContract)
    throw new AgentError(
      "Additional sessions are available when Fitness stores records contract 7.",
    );
  if ((plan.weeklyRuns || plan.datedRuns) && contract < runningContract)
    throw new AgentError(
      "Structured runs are available when Fitness stores records contract 6.",
    );
  const check = reviewPlan(
    a.settings,
    plan,
    a.today,
    access.read ? a.records : [],
    {
      entries: storedExercises(catalogue, contract),
      checkActivity: access.read,
      stored,
    },
  );
  if (check.ok && requiredContract(check.settings) > contract)
    throw new AgentError(
      "This plan uses fields Fitness can't save yet. Remove them and try again.",
    );
  return { settings: a.settings, today: a.today, check };
}

function proposalPreview(
  plan: StoredPlan,
  { settings, today, check }: ReturnType<typeof checkProposal>,
  checksActivity: boolean,
) {
  const accepted = check.ok ? check.settings : settings;
  const replacements = Object.entries(plan.datedRuns ?? {}).map(
    ([date, run]) => {
      const previous = scheduled(settings, date);
      return {
        date,
        type: "run",
        run,
        replaces: { type: previous.type, name: sessionName(previous) },
      };
    },
  );
  const additions = proposalAdditions(accepted, plan).map(
    ({ date, session, alongsideLabels, intro }) => {
      const routine =
        check.ok && session.type === "strength"
          ? scheduledSessions(accepted, date).find(
              ({ id }) => id === session.id,
            )?.routine
          : undefined;
      return {
        date,
        type: session.type,
        alongside: alongsideLabels,
        ...(session.type === "run"
          ? { run: session.run }
          : {
              routine: routine
                ? {
                    name: routine.name,
                    exercises: routine.exercises.map((exercise) =>
                      effectivePrescription(exercise, intro),
                    ),
                  }
                : session.routine,
            }),
      };
    },
  );
  const clearedOverrides = check.ok
    ? Object.keys(settings.dayPlans ?? {})
        .filter((date) => date >= today && !accepted.dayPlans?.[date])
        .sort()
        .map((date) => ({ date, name: sessionName(scheduled(settings, date)) }))
    : [];
  return {
    valid: check.ok,
    checksActivity,
    errors: check.ok ? [] : check.errors,
    warnings: check.warnings,
    datedSessions: [...replacements, ...additions].sort((a, b) =>
      a.date.localeCompare(b.date),
    ),
    clearedOverrides,
    ...(check.ok && (plan.schedule || plan.routines || plan.weeklyRuns)
      ? {
          weekly: {
            schedule: accepted.schedule,
            routines: accepted.routines,
            runs: Object.fromEntries(
              weekdays.flatMap((day, index) => {
                const run = accepted.weeklyRuns?.[day];
                return accepted.schedule[index] === "run" && run
                  ? [[day, run]]
                  : [];
              }),
            ),
          },
        }
      : {}),
  };
}

/** Checks a draft or records a proposal for the owner to review. */
export async function proposePlan(
  owner: string,
  access: AgentConnection,
  {
    requestId,
    dryRun,
    ...proposal
  }: PlanProposal & { requestId?: string; dryRun?: boolean },
) {
  if (dryRun) {
    const { records, contract } = await loadServed(owner, appContract);
    const plan = storePlan(proposal);
    return {
      dryRun: true,
      preview: proposalPreview(
        plan,
        checkProposal(account(records), plan, contract, access),
        access.read,
      ),
    };
  }
  if (requestId === undefined)
    throw new AgentError("Send a request ID to save a plan proposal.");
  return once(
    owner,
    access,
    "propose_plan",
    { requestId, ...proposal },
    async (change) => {
      const plan = storePlan(proposal);
      const contract = await change.contract();
      const { check } = checkProposal(
        account(await change.records()),
        plan,
        contract,
        access,
      );
      if (!check.ok)
        throw new AgentError(
          check.errors
            .map((e) => (e.path ? `${e.path}: ${e.message}` : e.message))
            .join("\n"),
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

/** A proposal's status and, while pending, how it would change the plan now. */
export async function getPlanProposal(
  owner: string,
  access: AgentConnection,
  input: { id: string; includePreview?: boolean },
) {
  const result = await proposalById(owner, input.id, {
    preview: input.includePreview !== false,
    readActivity: access.read,
  });
  if (!result) throw new AgentError("No plan proposal has this ID.");
  const { proposal, records, contract } = result;
  const summary = proposalSummary(proposal);
  if (proposal.status !== "pending" || input.includePreview === false)
    return summary;
  return {
    ...summary,
    preview: proposalPreview(
      proposal.plan,
      checkProposal(account(records), proposal.plan, contract, access, true),
      access.read,
    ),
  };
}
