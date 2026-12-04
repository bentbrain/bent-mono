import { putWindowMs } from "../src/server/photo-objects";
import type { PhotoObjects } from "../src/server/photo-objects";

/**
 * Photo storage in memory, for tests. Set `failing` to make `put`, `get`
 * or `remove` throw, as an unreachable bucket would, `beforePut` to run
 * something while an upload writes its object, `beforeGet` while a read
 * runs, and `clock.now` to move
 * time on. A write that starts after its window is refused, as R2 refuses
 * an expired signature.
 */
export function memoryPhotoObjects(location = "memory:test") {
  const objects = new Map<string, { bytes: Uint8Array; type: string }>();
  const failing = { put: false, get: false, remove: false };
  const hooks: {
    beforePut?: (key: string) => Promise<void>;
    beforeGet?: (key: string) => Promise<void>;
  } = {};
  const clock = { now: () => Date.now() };
  const store: PhotoObjects = {
    location,
    async put(key, bytes, contentType, reservedAt) {
      await hooks.beforePut?.(key);
      if (failing.put) throw new Error("Synthetic storage failure.");
      if (clock.now() > reservedAt.getTime() + putWindowMs)
        throw new Error("Photo storage PUT answered 403.");
      objects.set(key, { bytes: new Uint8Array(bytes), type: contentType });
    },
    async get(key) {
      await hooks.beforeGet?.(key);
      if (failing.get) throw new Error("Synthetic storage failure.");
      return objects.get(key)?.bytes ?? null;
    },
    async remove(key) {
      if (failing.remove) throw new Error("Synthetic storage failure.");
      objects.delete(key);
    },
  };
  return { store, objects, failing, hooks, clock };
}
