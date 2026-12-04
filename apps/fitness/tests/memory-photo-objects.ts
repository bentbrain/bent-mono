import type { PhotoObjects } from "../src/server/photo-objects";

/**
 * Photo storage in memory, for tests. Set `failing` to make `put`, `get`
 * or `remove` throw, as an unreachable bucket would, and `beforePut` to
 * run something while an upload writes its object.
 */
export function memoryPhotoObjects() {
  const objects = new Map<string, { bytes: Uint8Array; type: string }>();
  const failing = { put: false, get: false, remove: false };
  const hooks: { beforePut?: (key: string) => Promise<void> } = {};
  const store: PhotoObjects = {
    async put(key, bytes, contentType) {
      await hooks.beforePut?.(key);
      if (failing.put) throw new Error("Synthetic storage failure.");
      objects.set(key, { bytes: new Uint8Array(bytes), type: contentType });
    },
    async get(key) {
      if (failing.get) throw new Error("Synthetic storage failure.");
      return objects.get(key)?.bytes ?? null;
    },
    async remove(key) {
      if (failing.remove) throw new Error("Synthetic storage failure.");
      objects.delete(key);
    },
  };
  return { store, objects, failing, hooks };
}
