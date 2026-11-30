import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { pendingPrefix } from "./storage-keys";
import {
  mutationSchema,
  recordSchema,
  settingsId,
} from "@bent/fitness-contracts/domain";
import type {
  Entity,
  Mutation,
  RecordEntry,
  SaveResult,
} from "@bent/fitness-contracts/domain";
const pendingSchema = z.object({ request: mutationSchema, at: z.number() });
type Pending = z.infer<typeof pendingSchema>;
export type Transport = {
  load: () => Promise<{ owner: string; records: RecordEntry[] }>;
  save: (request: Mutation) => Promise<SaveResult>;
};
export function useSync(owner: string, transport: Transport) {
  const [records, setRecords] = useState<RecordEntry[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<
    (SaveResult & { status: "conflict" }) | null
  >(null);
  const [editorReset, setEditorReset] = useState(0);
  const [saving, setSaving] = useState(false);
  const [online, setOnline] = useState(true);
  const queue = useRef<Pending[]>([]),
    cloud = useRef<RecordEntry[]>([]),
    busy = useRef(false),
    conflictId = useRef<string | null>(null),
    needsRefresh = useRef(false);
  const prefix = pendingPrefix(owner);
  const readPending = useCallback(() => {
    const items: Pending[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) {
        const raw = localStorage.getItem(key);
        if (raw) items.push(pendingSchema.parse(JSON.parse(raw)));
      }
    }
    return items.sort(
      (a, b) =>
        a.at - b.at ||
        a.request.operationId.localeCompare(b.request.operationId),
    );
  }, [prefix]);
  const reload = useCallback(async () => {
    const result = await transport.load();
    if (!result) return;
    if (result.owner !== owner)
      throw new Error("Your account changed. Reload to continue.");
    cloud.current = z.array(recordSchema).parse(result.records);
    setRecords(cloud.current);
  }, [owner, transport]);
  useEffect(() => {
    let active = true;
    function restore() {
      try {
        queue.current = readPending();
        setPending(queue.current);
      } catch {
        setError(
          "A saved draft could not be read. Export the browser drafts before clearing them.",
        );
      }
    }
    restore();
    void reload()
      .then(() => {
        if (active) setReady(true);
      })
      .catch((e) => {
        if (active)
          setError(
            e instanceof Error
              ? e.message
              : "Could not load cloud data. Retry when connected.",
          );
      });
    const network = () => setOnline(navigator.onLine);
    const storage = (event: StorageEvent) => {
      if (event.key?.startsWith(prefix)) {
        restore();
        needsRefresh.current = true;
      }
    };
    network();
    window.addEventListener("online", network);
    window.addEventListener("offline", network);
    window.addEventListener("storage", storage);
    const unload = (e: BeforeUnloadEvent) => {
      if (queue.current.length) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      active = false;
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
      window.removeEventListener("storage", storage);
      window.removeEventListener("beforeunload", unload);
    };
  }, [prefix, readPending, reload]);
  const flush = useCallback(async () => {
    if (busy.current || !ready || !online || conflict) return;
    busy.current = true;
    setSaving(true);
    try {
      while (queue.current[0]) {
        const item = queue.current[0];
        const result = await transport.save(item.request);
        if (!result) return;
        if (result.status === "conflict") {
          conflictId.current = item.request.id;
          setConflict(result);
          setError(
            "This record changed on another device. Review both versions before continuing.",
          );
          break;
        }
        const next = cloud.current.filter((r) => r.id !== item.request.id);
        if (result.record) next.push(result.record);
        cloud.current = next;
        setRecords(next);
        localStorage.removeItem(prefix + item.request.operationId);
        queue.current = readPending();
        setPending(queue.current);
        setError("");
      }
      if (needsRefresh.current) {
        needsRefresh.current = false;
        await reload();
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Save failed. Your pending changes remain on this device.",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }, [conflict, online, prefix, readPending, ready, reload, transport]);
  useEffect(() => {
    if (!error) void flush();
  }, [pending, flush, error]);
  const visible = pending.reduce((list, p) => {
    const next = list.filter((r) => r.id !== p.request.id);
    if (p.request.data)
      next.push({
        id: p.request.id,
        revision: p.request.revision + 1,
        data: p.request.data,
        updatedAt: new Date(p.at).toISOString(),
      });
    return next;
  }, records);
  /**
   * The newest version of a record on this device, including changes another
   * tab queued. A removed or unknown record has no data.
   */
  function latest(id: string): { revision: number; data: Entity | null } {
    const previous = readPending()
      .filter((p) => p.request.id === id)
      .at(-1);
    if (previous)
      return {
        revision: previous.request.revision + 1,
        data: previous.request.data,
      };
    const record = cloud.current.find((r) => r.id === id);
    return { revision: record?.revision ?? 0, data: record?.data ?? null };
  }
  function put(
    data: Entity | null,
    id: string = crypto.randomUUID(),
    expectedRevision?: number,
  ) {
    if (!ready || conflict) {
      setError(
        "Load your data and resolve conflicting changes before editing.",
      );
      return false;
    }
    const { revision } = latest(id);
    if (expectedRevision !== undefined && revision !== expectedRevision) {
      setError(
        "This record changed since you opened it. Reopen it to load the current version before saving.",
      );
      return false;
    }
    const parsed = mutationSchema.safeParse({
      id,
      data,
      revision,
      operationId: crypto.randomUUID(),
    });
    if (!parsed.success) {
      setError(
        `This change was not saved. ${parsed.error.issues[0]?.message ?? "Check the values and try again."}`,
      );
      return false;
    }
    const request = parsed.data;
    const item = {
      request,
      at: Math.max(Date.now(), (queue.current.at(-1)?.at ?? 0) + 1),
    };
    try {
      localStorage.setItem(prefix + request.operationId, JSON.stringify(item));
      queue.current = readPending();
      setPending(queue.current);
      setError("");
      return true;
    } catch {
      setError(
        "Device storage is full or unavailable. This change was not saved. Free space and retry.",
      );
      return false;
    }
  }
  async function retry() {
    try {
      await reload();
      setReady(true);
      setError("");
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your account.");
      return false;
    }
  }
  async function useCloud() {
    const id = conflictId.current;
    if (!id) return;
    for (const item of queue.current.filter((p) => p.request.id === id))
      localStorage.removeItem(prefix + item.request.operationId);
    queue.current = readPending();
    setPending(queue.current);
    if (await retry()) {
      setEditorReset((value) => value + 1);
      conflictId.current = null;
      setConflict(null);
    }
  }
  function draftExport() {
    const browserDrafts: { key: string; raw: string | null }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix))
        browserDrafts.push({ key, raw: localStorage.getItem(key) });
    }
    return JSON.stringify(
      { format: "fitness-pending-v1", pending: queue.current, browserDrafts },
      null,
      2,
    );
  }
  return {
    records: visible,
    editorReset,
    ready,
    error,
    conflict,
    pending: pending.length,
    profilePending: pending.some((item) => item.request.id === settingsId),
    saving,
    online,
    put,
    latest,
    retry,
    useCloud,
    draftExport,
    settings: visible.find((r) => r.id === settingsId)?.data,
  };
}
export type Sync = ReturnType<typeof useSync>;
