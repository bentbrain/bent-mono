import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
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
  /** The owner's records and the records contract Fitness stores. */
  load: () => Promise<{
    owner: string;
    records: RecordEntry[];
    contract: number;
  }>;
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
  // The newest records contract Fitness stores, from its last load.
  const [storedContract, setStoredContract] = useState(1);
  const queue = useRef<Pending[]>([]),
    cloud = useRef<RecordEntry[]>([]),
    busy = useRef(false),
    conflictId = useRef<string | null>(null),
    needsRefresh = useRef(false);
  // Pages from releases before records contract 5 queue under v1 and
  // can't read v2, so they never show a change that uses newer exercises.
  // In the staged release their own changes use only the exercises they
  // know: from #123 Fitness refuses saves that use newer ones until it
  // serves contract 5, and from then on it refuses those pages' loads.
  // This page sends both queues and removes an entry, under either key,
  // only once Fitness has it or the owner discards it.
  const prefix = `fitness:pending:v2:${owner}:`;
  const legacyPrefix = `fitness:pending:v1:${owner}:`;
  const forget = useCallback(
    (operationId: string) => {
      localStorage.removeItem(prefix + operationId);
      localStorage.removeItem(legacyPrefix + operationId);
    },
    [legacyPrefix, prefix],
  );
  const readPending = useCallback(() => {
    const items = new Map<string, Pending>();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix) || key?.startsWith(legacyPrefix)) {
        const raw = localStorage.getItem(key);
        if (raw) {
          const item = pendingSchema.parse(JSON.parse(raw));
          items.set(item.request.operationId, item);
        }
      }
    }
    return [...items.values()].sort(
      (a, b) =>
        a.at - b.at ||
        a.request.operationId.localeCompare(b.request.operationId),
    );
  }, [legacyPrefix, prefix]);
  /** Reads both queues; a message when an entry can't be read. */
  const restoreQueue = useCallback(() => {
    try {
      queue.current = readPending();
      setPending(queue.current);
      return "";
    } catch {
      return "A saved draft could not be read. Export the browser drafts before clearing them.";
    }
  }, [readPending]);
  const reload = useCallback(async () => {
    const result = await transport.load();
    if (result.owner !== owner)
      throw new Error("Your account changed. Reload to continue.");
    cloud.current = z.array(recordSchema).parse(result.records);
    setRecords(cloud.current);
    setStoredContract(result.contract);
  }, [owner, transport]);
  useEffect(() => {
    let active = true;
    function restore() {
      const problem = restoreQueue();
      if (problem) setError(problem);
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
      if (
        event.key?.startsWith(prefix) ||
        event.key?.startsWith(legacyPrefix)
      ) {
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
  }, [legacyPrefix, prefix, reload, restoreQueue]);
  const flush = useCallback(async () => {
    if (busy.current || !ready || !online || conflict) return;
    busy.current = true;
    setSaving(true);
    try {
      let conflicted = false;
      // Another page can queue or send changes during a refresh. Its
      // storage event asks for another refresh, so send and refresh again
      // until none is due. A save's reply can be a replayed receipt, older
      // than the account, so the account is loaded again once the queue is
      // sent, and a record removed elsewhere doesn't stay on the page.
      for (;;) {
        while (queue.current[0]) {
          const item = queue.current[0];
          const result = await transport.save(item.request);
          if (result.status === "conflict") {
            conflictId.current = item.request.id;
            setConflict(result);
            setError(
              "This record changed on another device. Review both versions before continuing.",
            );
            conflicted = true;
            break;
          }
          // A replayed receipt can be older than a load applied before it;
          // the newer version stays.
          const held = cloud.current.find((r) => r.id === item.request.id);
          if (!held || held.revision <= item.request.revision + 1) {
            const next = cloud.current.filter((r) => r.id !== item.request.id);
            if (result.record) next.push(result.record);
            cloud.current = next;
            setRecords(next);
          }
          needsRefresh.current = true;
          forget(item.request.operationId);
          queue.current = readPending();
          setPending(queue.current);
          setError("");
        }
        if (conflicted || !needsRefresh.current) {
          if (needsRefresh.current) {
            needsRefresh.current = false;
            await reload();
          }
          break;
        }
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
  }, [conflict, forget, online, readPending, ready, reload, transport]);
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
      // Reading the queue again picks up drafts a failed read left out.
      setError(restoreQueue());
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
      forget(item.request.operationId);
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
      if (key?.startsWith(prefix) || key?.startsWith(legacyPrefix))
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
    saving,
    online,
    storedContract,
    put,
    latest,
    retry,
    useCloud,
    draftExport,
    settings: visible.find((r) => r.id === settingsId)?.data,
  };
}
export type Sync = ReturnType<typeof useSync>;
