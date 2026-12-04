import { Button } from "@bent/ui/sdk/button";
import { sameData } from "@bent/fitness-contracts/domain";
import type { Entity } from "@bent/fitness-contracts/domain";
import { Alert } from "./ui/alert";

/** The version of a record an editor opened. Saving checks it is still current. */
export type Opened<T extends Entity> = {
  id: string;
  revision: number;
  data: T;
};

/** Whether the record still matches the version the editor opened. */
export function editStatus(
  opened: Opened<Entity> | undefined,
  current: { revision: number; data: Entity | null } | undefined,
): "current" | "changed" | "removed" {
  if (!opened) return "current";
  if (!current?.data) return "removed";
  return current.revision === opened.revision &&
    sameData(current.data, opened.data)
    ? "current"
    : "changed";
}

/** What a confirmation acts on: a record's id, revision and contents. */
export function seenTarget(seen: Opened<Entity>) {
  return `${seen.id}:${seen.revision}:${JSON.stringify(seen.data)}`;
}

/**
 * Removes a record only if it still matches the version the person saw. A
 * cloud version can share a pending edit's revision, so the contents count.
 */
export function removeSeen(
  sync: {
    latest: (id: string) => { revision: number; data: Entity | null };
    put: (data: null, id: string, expectedRevision: number) => boolean;
  },
  seen: Opened<Entity>,
) {
  if (editStatus(seen, sync.latest(seen.id)) !== "current") return false;
  return sync.put(null, seen.id, seen.revision);
}

/** A workout correction an editor opened. A new correction has no data. */
export type OpenedCorrection = {
  id: string;
  revision: number;
  data: Extract<Entity, { kind: "workoutCorrection" }> | null;
};

/**
 * Whether a correction still matches the version its editor opened. Another
 * correction for the same workout, or a correction saved under the opened ID,
 * counts as a change.
 */
export function correctionStatus(
  opened: OpenedCorrection,
  current: { revision: number; data: Entity | null },
  other: { id: string } | undefined,
): "current" | "changed" | "removed" {
  if (other && other.id !== opened.id) return "changed";
  if (!opened.data)
    return current.data || current.revision !== opened.revision
      ? "changed"
      : "current";
  return editStatus({ ...opened, data: opened.data }, current);
}

/**
 * Explains that another device changed or removed the record being edited.
 * The form keeps the person's typed values until they choose what to save.
 */
export function EditConflict({
  status,
  noun,
  current,
  onKeepMine,
  onUseCurrent,
  onSaveAsNew,
}: {
  status: "changed" | "removed";
  noun: string;
  /** A short description of the saved version. */
  current?: string;
  onKeepMine: () => void;
  onUseCurrent: () => void;
  onSaveAsNew: () => void;
}) {
  return (
    <Alert
      variant="missed"
      data-slot="edit-conflict"
      className="col-span-full gap-3"
      role="alert"
    >
      {status === "changed" ? (
        <>
          <p className="m-0">
            This {noun} changed on another device after you opened it. Saved
            version: {current}. Your changes are still in the form.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button appearance="primary" onClick={onKeepMine}>
              Save my changes instead
            </Button>
            <Button appearance="outline" onClick={onUseCurrent}>
              Load saved version
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="m-0">
            This {noun} was removed on another device. Your changes are still in
            the form.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button appearance="primary" onClick={onSaveAsNew}>
              Save my changes as a new {noun}
            </Button>
          </div>
        </>
      )}
    </Alert>
  );
}
