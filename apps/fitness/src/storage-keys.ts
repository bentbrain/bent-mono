import type { RecordEntry } from "@bent/fitness-contracts/domain";

export function pendingPrefix(owner: string, version: 1 | 2) {
  return `fitness:pending:v${version}:${owner}:`;
}

function workoutPrefix(owner: string, version: 1 | 2) {
  return `bent:fitness:inputs:v${version}:${owner}:`;
}

export function workoutRestPrefix(owner: string) {
  return `bent:fitness:rest:v1:${owner}:`;
}

export function workoutInputKey(owner: string, workoutId: string) {
  return workoutPrefix(owner, 2) + workoutId;
}

export function workoutRestKey(owner: string, workoutId: string) {
  return workoutRestPrefix(owner) + workoutId;
}

/** Typed values kept before units were stored with each value. */
export function legacyWorkoutInputKey(owner: string, workoutId: string) {
  return workoutPrefix(owner, 1) + workoutId;
}

export function clearAccountDrafts(storage: Storage, owner: string) {
  const prefixes = [
    pendingPrefix(owner, 1),
    pendingPrefix(owner, 2),
    workoutPrefix(owner, 1),
    workoutPrefix(owner, 2),
    workoutRestPrefix(owner),
  ];
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key && prefixes.some((prefix) => key.startsWith(prefix)))
      storage.removeItem(key);
  }
}

/** Removes stored rest overrides for workouts that are no longer active. */
export function pruneRestOverrides(
  storage: Storage,
  owner: string,
  records: readonly RecordEntry[],
) {
  const prefix = workoutRestPrefix(owner);
  const active = new Set(
    records.flatMap((record) =>
      record.data.kind === "workout" && !record.data.finishedAt
        ? [record.id]
        : [],
    ),
  );
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    if (!active.has(id)) storage.removeItem(key);
  }
}
