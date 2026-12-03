import { z } from "zod";
import { displayLoad, loadWording, toKg, workoutSchema } from "@bent/fitness-contracts/domain";
import type { Exercise, RecordEntry, Settings, Workout } from "@bent/fitness-contracts/domain";
import { parseRestOverride } from "@bent/fitness-contracts/timing";

/*
 * Typed workout values. Text typed into a set field stays on this iPhone
 * until the person leaves the set, presses a set action or finishes. It is
 * kept in the per-device drafts table, so it survives leaving the screen,
 * closing the app and restarting the iPhone.
 */

export type Units = Settings["units"];

/**
 * Text typed into a workout field. `units` is the weight unit shown when the
 * text was typed. `base` is the saved value the text started from, with
 * weights in kilograms, or null when the starting value is unknown.
 */
export type Buffered = {
  text: string;
  base: string | null;
  units: Units | null;
};
export type InputBuffer = Record<string, Buffered>;

const bufferSchema = z.record(
  z.string().max(40),
  z.object({
    text: z.string().max(2000),
    base: z.string().max(2000).nullable(),
    units: z.enum(["kg", "lb"]).nullable(),
  }),
);
/** Typed values kept before units were recorded with them. */
const legacyBufferSchema = z.record(
  z.string().max(40),
  z.object({ text: z.string().max(2000), base: z.string().max(2000) }),
);

const fieldPattern = /^(\d+):(\d+):(loadKg|value|right|rir)$/;
const isLoad = (key: string) => key.endsWith(":loadKg");

export type NumberField = "loadKg" | "value" | "right" | "rir";
export const fieldKey = (exercise: number, set: number, field: NumberField) => `${exercise}:${set}:${field}`;
export const setKeys = (exercise: number, set: number) =>
  (["loadKg", "value", "right", "rir"] satisfies NumberField[]).map((field) => fieldKey(exercise, set, field));

/** The saved value of a field as the editor displays it. */
export function savedText(workout: Workout, key: string, units: Units) {
  if (key === "notes") return workout.notes;
  const match = fieldPattern.exec(key);
  const set = match ? workout.exercises[Number(match[1])]?.sets[Number(match[2])] : undefined;
  if (!match || !set) return undefined;
  if (match[3] === "loadKg") return String(displayLoad(set.loadKg, units));
  if (match[3] === "right") return set.right === null ? "" : String(set.right);
  if (match[3] === "rir") return String(set.rir);
  return String(set.value);
}

/** The saved value of a field, with weights in kilograms at full precision. */
export function savedBase(workout: Workout, key: string) {
  const match = fieldPattern.exec(key);
  if (match?.[3] !== "loadKg") return savedText(workout, key, "kg");
  const set = workout.exercises[Number(match[1])]?.sets[Number(match[2])];
  return set ? String(set.loadKg) : undefined;
}

/** Typed text as it reads in the current units. */
export function shownText(key: string, entry: Buffered, units: Units) {
  if (!isLoad(key) || !entry.units || entry.units === units) return entry.text;
  const trimmed = entry.text.trim();
  const number = Number(trimmed);
  return trimmed && Number.isFinite(number) ? String(displayLoad(toKg(number, entry.units), units)) : entry.text;
}

/**
 * Applies typed text to a workout. Returns the updated workout, a message for
 * invalid text, or null when the field no longer exists in this workout.
 */
export function applyText(workout: Workout, key: string, text: string, units: Units): Workout | string | null {
  if (key === "notes") return { ...workout, notes: text.slice(0, 2000) };
  const match = fieldPattern.exec(key);
  const exerciseIndex = Number(match?.[1]);
  const setIndex = Number(match?.[2]);
  const field = match?.[3];
  const exercise = workout.exercises[exerciseIndex];
  const set = exercise?.sets[setIndex];
  // A weight typed for an exercise that records none, such as a band exercise, has no field to apply to.
  if (!match || !exercise || !set || (field === "loadKg" && !loadWording(exercise.prescription, units).weighed))
    return null;
  const prescription = exercise.prescription;
  const label =
    field === "loadKg"
      ? "weight"
      : field === "rir"
        ? "reps left"
        : prescription.mode === "seconds"
          ? "seconds"
          : "reps";
  const trimmed = text.trim();
  const number = Number(trimmed);
  if (!trimmed || !Number.isFinite(number) || number < 0) return `Enter ${label} as a number of 0 or more.`;
  const next = { ...set };
  if (field === "loadKg") {
    next.loadKg = toKg(number, units);
    if (next.loadKg > 1000) return "Enter a weight up to 1000 kg.";
  } else if (field === "rir") {
    if (!Number.isInteger(number) || number > 10) return "Enter reps left as a whole number from 0 to 10.";
    next.rir = number;
  } else {
    if (number > 600) return `Enter ${label} up to 600.`;
    if (prescription.mode === "reps" && !Number.isInteger(number)) return "Enter reps as a whole number.";
    if (field === "right") next.right = number;
    else next.value = number;
  }
  return {
    ...workout,
    exercises: workout.exercises.map((item, i) =>
      i === exerciseIndex ? { ...item, sets: item.sets.map((value, j) => (j === setIndex ? next : value)) } : item,
    ),
  };
}

/**
 * Moves values kept without units to the current format. Their weights have
 * an unknown starting point, so they wait for the person to confirm them.
 */
export function migrateLegacy(legacy: Record<string, { text: string; base: string }>): InputBuffer {
  return Object.fromEntries(
    Object.entries(legacy).map(([key, entry]) => [
      key,
      isLoad(key) ? { text: entry.text, base: null, units: null } : { text: entry.text, base: entry.base, units: null },
    ]),
  );
}

/** Whether a background save keeps the value for the person to review. */
export function holdInBackground(workout: Workout, key: string, entry: Buffered) {
  return !hiddenField(workout, key) && (entry.base === null || savedBase(workout, key) !== entry.base);
}

/** Whether `key` is a field the editor doesn't show, such as a weight typed for an exercise that now records none. Saving drops it. */
export function hiddenField(workout: Workout, key: string) {
  const match = fieldPattern.exec(key);
  const prescription = workout.exercises[Number(match?.[1])]?.prescription;
  return match?.[3] === "loadKg" && prescription !== undefined && !loadWording(prescription, "kg").weighed;
}

/** Weights kept without units, waiting for the person to confirm them. Hidden fields don't count. */
export function unconfirmedKeys(buffer: InputBuffer, workout: Workout) {
  return Object.entries(buffer)
    .filter(([key, entry]) => entry.base === null && !hiddenField(workout, key))
    .map(([key]) => key);
}

/** Per-device draft storage for one account: get, set and remove by key. */
export type DraftBackend = {
  get: (key: string) => string | null;
  set: (key: string, value: string) => void;
  remove: (key: string) => void;
  /** Keeps each value, or removes the key where the value is null, all together or not at all. */
  apply: (changes: Record<string, string | null>) => void;
};

const workoutRestPrefix = "workout-rest:v1:";
const keptDraftPrefix = "workout-inputs:kept:v2:";

/*
 * Draft keys use the workout ID in lower case, as Fitness stores it. An
 * older build kept drafts for a workout the Watch started under the
 * upper-case ID, so reads also look there. The store retires those drafts
 * the next time it writes.
 */

/**
 * The draft keys for a workout's typed values: current and earlier format,
 * and the key an older build used for an upper-case workout ID.
 */
export function workoutInputKeys(workoutId: string) {
  return {
    current: `workout-inputs:v2:${workoutId.toLowerCase()}`,
    legacy: `workout-inputs:v1:${workoutId.toLowerCase()}`,
    older: `workout-inputs:v2:${workoutId.toUpperCase()}`,
  };
}

/** The draft key for a custom rest length chosen for one workout on this device. */
export function workoutRestKey(workoutId: string) {
  return `${workoutRestPrefix}${workoutId.toLowerCase()}`;
}

/** The custom rest length kept for one workout on this device, under either spelling of its ID. */
export function storedRestOverride(get: (key: string) => string | null, workoutId: string) {
  return (
    parseRestOverride(get(workoutRestKey(workoutId))) ??
    parseRestOverride(get(`${workoutRestPrefix}${workoutId.toUpperCase()}`))
  );
}

/** Removes a workout's custom rest length on this device, under either spelling of its ID. */
export function forgetRestOverride(backend: Pick<DraftBackend, "apply">, workoutId: string) {
  backend.apply({ [workoutRestKey(workoutId)]: null, [`${workoutRestPrefix}${workoutId.toUpperCase()}`]: null });
}

/** Draft entries that hold unsaved typed values, excluding local rest preferences. */
export function unsavedDrafts(all: Record<string, string>) {
  return Object.fromEntries(Object.entries(all).filter(([key]) => !key.startsWith(workoutRestPrefix)));
}

/** Removes stored rest overrides for workouts that are no longer active. */
export function pruneRestOverrides(
  keys: readonly string[],
  records: readonly RecordEntry[],
  remove: (key: string) => void,
) {
  const active = new Set(
    records.flatMap((record) =>
      record.data.kind === "workout" && !record.data.finishedAt ? [record.id.toLowerCase()] : [],
    ),
  );
  for (const key of keys) {
    if (!key.startsWith(workoutRestPrefix)) continue;
    const id = key.slice(workoutRestPrefix.length);
    if (!active.has(id.toLowerCase())) remove(key);
  }
}

function parse<T>(raw: string | null, schema: z.ZodType<T>) {
  if (raw === null) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The typed values for one workout on this iPhone. Values kept in the
 * earlier format, or by an older build under the upper-case workout ID, are
 * read with the current ones and retired on the next successful write.
 * Where an older draft holds a different value for a field, the current
 * value wins and the older draft stays in the draft export until the person
 * discards the workout's typed values. An unreadable entry is ignored rather
 * than blocking the editor.
 */
export class WorkoutInputStore {
  readonly buffer: InputBuffer;
  private retire: Record<string, string | null>;
  private readonly keys: ReturnType<typeof workoutInputKeys>;
  private readonly kept: string;
  /** An older draft kept for export because it disagreed with the current values. */
  readonly retained: string | null;
  constructor(
    private backend: DraftBackend,
    workoutId: string,
  ) {
    this.keys = workoutInputKeys(workoutId);
    this.kept = `${keptDraftPrefix}${workoutId.toUpperCase()}`;
    const current = parse(backend.get(this.keys.current), bufferSchema);
    const legacy = parse(backend.get(this.keys.legacy), legacyBufferSchema);
    const olderText = this.keys.older === this.keys.current ? null : backend.get(this.keys.older);
    const older = parse(olderText, bufferSchema);
    this.retire = {};
    if (legacy !== undefined) this.retire[this.keys.legacy] = null;
    if (olderText !== null) {
      const differs =
        !older ||
        Object.entries(older).some(
          ([field, entry]) => current?.[field] && JSON.stringify(current[field]) !== JSON.stringify(entry),
        );
      if (differs) this.retire[this.kept] = olderText;
      this.retire[this.keys.older] = null;
    }
    this.buffer = { ...(legacy ? migrateLegacy(legacy) : {}), ...older, ...current };
    this.retained = this.retire[this.kept] ?? backend.get(this.kept);
  }
  /** Replaces the kept values. Throws when the iPhone's storage refuses the write. */
  write(next: InputBuffer) {
    this.save({ [this.keys.current]: Object.keys(next).length ? JSON.stringify(next) : null });
  }
  /** Discards every kept value for this workout, including an older draft kept for export. */
  clear() {
    this.save({ [this.keys.current]: null, [this.keys.legacy]: null, [this.keys.older]: null, [this.kept]: null });
  }
  private save(change: Record<string, string | null>) {
    this.backend.apply({ ...this.retire, ...change });
    this.retire = {};
  }
}

/** Removes a workout's typed values and rest override, for example once it is finished. */
export function forgetWorkoutInputs(backend: DraftBackend, workoutId: string) {
  new WorkoutInputStore(backend, workoutId).clear();
  forgetRestOverride(backend, workoutId);
}

export type CommitOptions = {
  /** Keys to save. Every buffered key is saved when omitted. */
  keys?: string[];
  change?: (workout: Workout) => Workout;
  /** Save valid fields and keep invalid or changed ones for the person to review. */
  background?: boolean;
  /** Drop invalid text in the selected keys instead of blocking the save. */
  dropInvalid?: boolean;
  /** Where to show a message when the save is blocked. */
  place?: string;
};

export type CommitPlan =
  /** Typed text is invalid; nothing is saved. */
  | { status: "invalid"; failed: Record<string, string>; kept: string[]; done: string[] }
  /** The resulting workout breaks a workout rule; nothing is saved. */
  | { status: "rejected"; message: string; failed: Record<string, string>; kept: string[]; done: string[] }
  /** The workout to save, and whether it differs from the saved one. */
  | {
      status: "ready";
      workout: Workout;
      changed: boolean;
      failed: Record<string, string>;
      kept: string[];
      done: string[];
    };

/**
 * Works out what a save of typed values would do. `done` lists the keys the
 * save consumes, `failed` the keys with invalid text and `kept` the keys a
 * background save leaves for the person to review.
 */
export function planCommit(
  workout: Workout,
  buffer: InputBuffer,
  units: Units,
  options: CommitOptions = {},
): CommitPlan {
  let next = workout;
  const done: string[] = [];
  const failed: Record<string, string> = {};
  const kept: string[] = [];
  for (const [key, entry] of Object.entries(buffer)) {
    if (options.keys && !options.keys.includes(key)) continue;
    // Background saves keep values whose starting point changed or is unknown.
    if (options.background && holdInBackground(workout, key, entry)) {
      kept.push(key);
      continue;
    }
    // Weights save in the units they were typed in. A value without
    // recorded units is saved in the units shown next to it.
    const result = applyText(next, key, entry.text, entry.units ?? units);
    if (typeof result === "string") {
      if (options.dropInvalid) done.push(key);
      else failed[key] = result;
      continue;
    }
    if (result) next = result;
    done.push(key);
  }
  if (!options.background && Object.keys(failed).length) return { status: "invalid", failed, kept, done };
  if (options.change) next = options.change(next);
  const parsed = workoutSchema.safeParse(next);
  if (!parsed.success)
    return {
      status: "rejected",
      message: parsed.error.issues[0]?.message ?? "Check your results.",
      failed,
      kept,
      done,
    };
  return {
    status: "ready",
    workout: parsed.data,
    changed: JSON.stringify(parsed.data) !== JSON.stringify(workout),
    failed,
    kept,
    done,
  };
}

/** One number input in a set row. */
export type SetInput = {
  field: NumberField;
  /** The short heading above the input. */
  heading: string;
  /** What VoiceOver reads after the set name, such as "weight". */
  spoken: string;
  /** Whole numbers only, which shows the number pad without a decimal point. */
  integer: boolean;
  /** What VoiceOver adds about the value, such as "In kg per dumbbell". */
  hint?: string;
};

/** The inputs a set of this exercise records, in display order. */
export function setInputs(prescription: Exercise, units: Units): SetInput[] {
  const seconds = prescription.mode === "seconds";
  const wording = loadWording(prescription, units);
  const amount = seconds ? "seconds" : "reps";
  const inputs: SetInput[] = [];
  if (wording.weighed)
    inputs.push({
      field: "loadKg",
      heading: wording.heading,
      spoken: "weight",
      integer: false,
      hint: `In ${wording.unit}`,
    });
  inputs.push({
    field: "value",
    heading: seconds ? (prescription.side ? "Left seconds" : "Seconds") : prescription.side ? "Left reps" : "Reps",
    spoken: amount,
    integer: !seconds,
  });
  if (prescription.side)
    inputs.push({
      field: "right",
      heading: seconds ? "Right seconds" : "Right reps",
      spoken: `right ${amount}`,
      integer: !seconds,
    });
  if (!seconds) inputs.push({ field: "rir", heading: "Reps left", spoken: "reps in reserve", integer: true });
  return inputs;
}
