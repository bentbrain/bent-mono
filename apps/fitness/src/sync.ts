import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  pendingPrefix,
  pruneRestOverrides,
  readRestOverrides,
  workoutRestKey,
  workoutRestPrefix,
} from "./storage-keys";
import {
  acknowledgedRecords,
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
import { weekActivityConflict } from "@bent/fitness-contracts/week";
import { pageOutdatedMessage } from "./page-outdated";
/**
 * A queued change and when it was queued. `acknowledgedAt` is when Fitness
 * answered it without saying whether the reply was a first save or a
 * repeat; the change then waits, unsent and out of view, for a load that
 * starts later to show how Fitness has it.
 */
const pendingSchema = z.object({
  request: mutationSchema,
  at: z.number(),
  acknowledgedAt: z.number().optional(),
});
type Pending = z.infer<typeof pendingSchema>;
const draftReadWarning =
  "A saved draft could not be read. Export the browser drafts before clearing them.";
function readDraft(key: string) {
  const raw = localStorage.getItem(key);
  return raw === null ? undefined : pendingSchema.parse(JSON.parse(raw));
}
export type Transport = {
  /**
   * The owner's records and the records contract Fitness stores, which
   * deployments from before records contract 5 leave out.
   */
  load: (signal: AbortSignal) => Promise<{
    owner: string;
    records: RecordEntry[];
    contract?: number;
  }>;
  /** Saves `request`, queued for `owner`, which Fitness refuses for anyone else. */
  save: (
    request: Mutation,
    owner: string,
    signal: AbortSignal,
  ) => Promise<SaveResult>;
};
/** How long a load or save may take before it fails as a connection error. */
const deadlineMs = 30_000;
/** Thrown for work an account's lane no longer runs. */
class LaneClosed extends Error {}
/**
 * A signal for one request that aborts when `lane` does or after
 * `deadlineMs`, without `AbortSignal.any` or `AbortSignal.timeout`, which
 * some browsers the site supports lack. `done` stops the timer.
 */
function requestSignal(lane: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const close = () => controller.abort();
  lane.addEventListener("abort", close, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadlineMs);
  if (lane.aborted) close();
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    done() {
      clearTimeout(timer);
      lane.removeEventListener("abort", close);
    },
  };
}
/** Stops a task whose request was aborted before its reply is used. */
function stopIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new LaneClosed();
}
export function useSync(owner: string, transport: Transport) {
  const [records, setRecords] = useState<RecordEntry[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setErrorState] = useState("");
  const syncError = useRef("");
  const setError = useCallback((message: string) => {
    syncError.current = message;
    setErrorState(message);
  }, []);
  const [conflict, setConflict] = useState<
    (SaveResult & { status: "conflict" }) | null
  >(null);
  const [editorReset, setEditorReset] = useState(0);
  const [saving, setSaving] = useState(false);
  const [online, setOnline] = useState(true);
  // The newest records contract Fitness stores, from its last load.
  const [storedContract, setStoredContract] = useState(1);
  // Counts passes run again after a failure that came back online.
  const [sendAgain, setSendAgain] = useState(0);
  const queue = useRef<Pending[]>([]),
    queueUnreadable = useRef(false),
    cloud = useRef<RecordEntry[]>([]),
    busy = useRef(false),
    conflictId = useRef<string | null>(null),
    // What the open conflict says, shown again when a draft warning clears.
    conflictNotice = useRef(""),
    needsRefresh = useRef(false),
    crossTabActivity = useRef(0),
    // Whether the error shown came from losing the connection, which
    // coming back online clears.
    connectionError = useRef(false),
    // Whether a load has succeeded since the page opened.
    loaded = useRef(false),
    // Whether a first load is in flight, and whether the page came back
    // online while it was, so a late failure still runs it again.
    opening = useRef(false),
    cameOnline = useRef(false),
    // Whether the page came back online while a pass of saves and loads
    // was in flight, so a late failure runs the pass again.
    sendingCameOnline = useRef(false);
  // Pages from releases before records contract 5 queue under v1 and
  // can't read v2, so they never show a change that uses newer exercises.
  // Their own changes use only the exercises they know: Fitness refuses
  // saves that use newer ones until it stores contract 5, and from then on
  // it refuses those pages' loads. This page sends both queues and removes
  // an entry, under either key, only once Fitness has it or the owner
  // discards it.
  const prefix = pendingPrefix(owner, 2);
  const legacyPrefix = pendingPrefix(owner, 1);
  const forget = useCallback(
    (operationId: string) => {
      localStorage.removeItem(prefix + operationId);
      localStorage.removeItem(legacyPrefix + operationId);
    },
    [legacyPrefix, prefix],
  );
  const pendingKeys = useCallback(() => {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix) || key?.startsWith(legacyPrefix))
        keys.push(key);
    }
    return keys;
  }, [legacyPrefix, prefix]);
  const readPending = useCallback(() => {
    const items = new Map<string, Pending>();
    for (const key of pendingKeys()) {
      const item = readDraft(key);
      if (item) items.set(item.request.operationId, item);
    }
    // A save acknowledgement can survive in memory when the browser
    // refused to write it. Keep the mark only while its draft still exists.
    for (const previous of queue.current) {
      if (previous.acknowledgedAt === undefined) continue;
      const id = previous.request.operationId;
      const item = items.get(id);
      if (item && item.acknowledgedAt === undefined)
        items.set(id, { ...item, acknowledgedAt: previous.acknowledgedAt });
    }
    return [...items.values()].sort(
      (a, b) =>
        a.at - b.at ||
        a.request.operationId.localeCompare(b.request.operationId),
    );
  }, [pendingKeys]);
  /** Reads both queues; a message when an entry can't be read. */
  const restoreQueue = useCallback(() => {
    try {
      queue.current = readPending();
      queueUnreadable.current = false;
      setPending(queue.current);
      return "";
    } catch {
      queueUnreadable.current = true;
      return draftReadWarning;
    }
  }, [readPending]);
  // Loads and saves run one at a time, in the order requested, and each
  // applies its reply before the next starts, as the iPhone app's do. A
  // save's reply then can't land after a load that started later. The
  // lane belongs to this account's view: it closes when the view goes or
  // the account changes, cancelling what it hasn't run and stopping what
  // it is running before the reply touches anything. Each request has a
  // deadline, after which it fails as a connection error.
  const lane = useRef<Promise<unknown>>(Promise.resolve());
  const laneOpen = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    laneOpen.current = controller;
    return () => {
      controller.abort(new LaneClosed());
      if (laneOpen.current === controller) laneOpen.current = null;
    };
  }, [owner]);
  const serial = useCallback(<T>(task: (signal: AbortSignal) => Promise<T>) => {
    const controller = laneOpen.current;
    const run = lane.current.then(async () => {
      if (!controller || controller.signal.aborted) throw new LaneClosed();
      const request = requestSignal(controller.signal);
      try {
        return await task(request.signal);
      } catch (error) {
        if (controller.signal.aborted) throw new LaneClosed();
        if (request.timedOut())
          throw new TypeError(
            "Fitness didn't answer in time. Your changes stay in this browser.",
          );
        throw error;
      } finally {
        request.done();
      }
    });
    lane.current = run.catch(() => undefined);
    return run;
  }, []);
  const reload = useCallback(
    () =>
      serial(async (signal) => {
        const started = Date.now();
        const activityBefore = crossTabActivity.current;
        let overridesBefore: Map<string, string> | null = null;
        try {
          overridesBefore = readRestOverrides(localStorage, owner);
        } catch {
          overridesBefore = null;
        }
        const result = await transport.load(signal);
        stopIfAborted(signal);
        if (!result) throw new LaneClosed();
        if (result.owner !== owner)
          throw new Error("Your account changed. Reload to continue.");
        // A deployment from before records contract 5 can't save the records
        // this page reads.
        if (typeof result.contract !== "number")
          throw new Error(pageOutdatedMessage);
        cloud.current = z.array(recordSchema).parse(result.records);
        setRecords(cloud.current);
        setStoredContract(result.contract);
        // This load shows the changes Fitness answered before it started.
        const settled = queue.current.filter(
          (p) => p.acknowledgedAt !== undefined && p.acknowledgedAt <= started,
        );
        let problem = "";
        if (settled.length) {
          for (const p of settled) forget(p.request.operationId);
          problem = restoreQueue();
          if (problem) {
            queue.current = queue.current.filter((p) => !settled.includes(p));
            setPending(queue.current);
          }
        }
        if (
          overridesBefore &&
          overridesBefore.size > 0 &&
          queue.current.length === 0 &&
          !queueUnreadable.current &&
          !needsRefresh.current &&
          crossTabActivity.current === activityBefore
        ) {
          try {
            pruneRestOverrides(
              localStorage,
              owner,
              cloud.current,
              overridesBefore,
            );
          } catch {
            // Ignore unavailable device storage.
          }
        }
        return problem;
      }),
    [forget, owner, restoreQueue, serial, transport],
  );
  /**
   * The message for a save Fitness refused with an error. A deployment from
   * before records contract 5 refuses this page's saves, so one load checks
   * which deployment answered.
   */
  const saveFailure = useCallback(
    async (error: unknown) => {
      const message =
        error instanceof Error
          ? error.message
          : "Save failed. Your pending changes remain on this device.";
      const controller = laneOpen.current;
      if (message === pageOutdatedMessage || !controller) return message;
      const request = requestSignal(controller.signal);
      try {
        const answer = await transport.load(request.signal);
        return typeof answer.contract === "number"
          ? message
          : pageOutdatedMessage;
      } catch {
        return message;
      } finally {
        request.done();
      }
    },
    [transport],
  );
  useEffect(() => {
    let active = true;
    function restore() {
      const wasUnreadable = queueUnreadable.current;
      const problem = restoreQueue();
      if (problem) setError(problem);
      // Another tab fixed or removed the unreadable draft, so uploads resume,
      // or an open conflict shows again with its export. A first load that
      // failed runs again, whichever error it shows.
      else if (syncError.current === draftReadWarning || wasUnreadable) {
        const warning = syncError.current === draftReadWarning;
        if (conflictId.current !== null) {
          if (warning) setError(conflictNotice.current);
        } else if (loaded.current || opening.current) {
          if (warning) setError("");
        } else void retry();
      }
    }
    restore();
    opening.current = true;
    cameOnline.current = false;
    // A load this view no longer shows leaves everything to the one that
    // replaced it.
    void reload()
      .then((problem) => {
        if (!active) return;
        opening.current = false;
        loaded.current = true;
        setReady(true);
        if (problem) setError(problem);
      })
      .catch((e) => {
        if (!active || e instanceof LaneClosed) return;
        opening.current = false;
        setError(
          e instanceof Error
            ? e.message
            : "Could not load cloud data. Retry when connected.",
        );
        openingFailed(e);
      });
    const network = (event?: Event) => {
      setOnline(navigator.onLine);
      if (event?.type === "online") {
        if (opening.current) cameOnline.current = true;
        if (busy.current) sendingCameOnline.current = true;
      }
      // Back online, a send or load that failed for want of a connection
      // runs again, so changes waiting for a load settle without a retry.
      if (navigator.onLine && connectionError.current) {
        connectionError.current = false;
        // A first load that failed runs again, then the queue flushes.
        if (loaded.current) setError(restoreQueue());
        else void retry();
      }
    };
    const restPrefix = workoutRestPrefix(owner);
    const storage = (event: StorageEvent) => {
      if (
        event.key?.startsWith(prefix) ||
        event.key?.startsWith(legacyPrefix) ||
        // Another tab cleared storage, which removes an unreadable draft too.
        (event.key === null && queueUnreadable.current)
      ) {
        crossTabActivity.current += 1;
        // Asked first, so a load restore() starts covers this change.
        needsRefresh.current = true;
        restore();
      } else if (event.key === null || event.key.startsWith(restPrefix)) {
        crossTabActivity.current += 1;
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
  }, [legacyPrefix, owner, prefix, reload, restoreQueue, setError]);
  /**
   * Marks a queued change Fitness answered without saying whether it was a
   * first save, under its key. If the browser can't store it, the mark
   * still applies to this page.
   */
  const holdForLoad = useCallback(
    (item: Pending) => {
      const held = { ...item, acknowledgedAt: Date.now() };
      for (const key of [prefix, legacyPrefix].map(
        (start) => start + item.request.operationId,
      ))
        try {
          if (localStorage.getItem(key) !== null)
            localStorage.setItem(key, JSON.stringify(held));
        } catch {
          // Device storage is full or unavailable.
        }
      queue.current = queue.current.map((p) =>
        p.request.operationId === held.request.operationId ? held : p,
      );
      setPending(queue.current);
    },
    [legacyPrefix, prefix],
  );
  const flush = useCallback(async () => {
    if (
      busy.current ||
      queueUnreadable.current ||
      !ready ||
      !online ||
      conflict
    )
      return;
    // A refresh asked for during this load asks again; a load that fails
    // stays due, so the next pass, such as one back online, runs it.
    const refresh = async () => {
      needsRefresh.current = false;
      try {
        const problem = await reload();
        if (problem) setError(problem);
        return !problem;
      } catch (error) {
        needsRefresh.current = true;
        throw error;
      }
    };
    busy.current = true;
    sendingCameOnline.current = false;
    setSaving(true);
    connectionError.current = false;
    // Changes waiting for a load settle with the load this flush runs.
    if (queue.current.some((p) => p.acknowledgedAt !== undefined))
      needsRefresh.current = true;
    try {
      let conflicted = false;
      // Another page can queue or send changes during a refresh. Its
      // storage event asks for another refresh, so send and refresh again
      // until none is due. Once the queue is sent, the account is loaded
      // again, so changes other devices made while it was sending show.
      for (;;) {
        for (;;) {
          if (queueUnreadable.current) return;
          // Changes Fitness answered already wait for a load, not a resend.
          if (!queue.current.some((p) => p.acknowledgedAt === undefined)) break;
          const sent = await serial(async (signal) => {
            // Read in the lane so queued saves never use a draft another
            // tab removed, or send while another draft is unreadable.
            if (queueUnreadable.current) return "unreadable";
            const problem = restoreQueue();
            if (problem) {
              setError(problem);
              return "unreadable";
            }
            if (queue.current.some((p) => p.acknowledgedAt !== undefined))
              needsRefresh.current = true;
            const item = queue.current.find(
              (p) => p.acknowledgedAt === undefined,
            );
            if (!item) return "empty";
            const result = await transport.save(item.request, owner, signal);
            stopIfAborted(signal);
            if (!result) throw new LaneClosed();
            if (result.status === "conflict") {
              conflictId.current = item.request.id;
              conflictNotice.current =
                result.reason === weekActivityConflict.reason
                  ? weekActivityConflict.message
                  : "This record changed on another device. Review both versions before continuing.";
              setConflict(result);
              setError(conflictNotice.current);
              return "conflict";
            }
            // A first save's reply holds the saved record, and a replayed
            // one the record as Fitness has it now. Without either marker,
            // the change waits for the next load.
            const acknowledged = acknowledgedRecords(
              cloud.current,
              item.request,
              result,
            );
            needsRefresh.current = true;
            if (!acknowledged.settled) {
              holdForLoad(item);
              return "held";
            }
            cloud.current = acknowledged.records;
            setRecords(acknowledged.records);
            if (result.contract !== undefined)
              setStoredContract(result.contract);
            forget(item.request.operationId);
            if (
              item.request.data === null ||
              (item.request.data.kind === "workout" &&
                item.request.data.finishedAt)
            ) {
              try {
                localStorage.removeItem(workoutRestKey(owner, item.request.id));
              } catch {
                // Ignore unavailable device storage.
              }
            }
            const remainingProblem = restoreQueue();
            if (remainingProblem) {
              queue.current = queue.current.filter(
                (p) => p.request.operationId !== item.request.operationId,
              );
              setPending(queue.current);
            }
            setError(remainingProblem);
            return "saved";
          });
          if (sent === "unreadable") return;
          if (sent === "empty") break;
          if (sent === "conflict") {
            conflicted = true;
            break;
          }
        }
        if (conflicted || !needsRefresh.current) {
          if (needsRefresh.current) await refresh();
          break;
        }
        if (!(await refresh())) break;
      }
    } catch (e) {
      // The account's view has gone: nothing more to show or store.
      if (e instanceof LaneClosed) return;
      // A request that couldn't reach Fitness fails with a TypeError.
      const fromConnection = e instanceof TypeError || !navigator.onLine;
      // Back online while the pass was in flight: it runs again.
      if (fromConnection && sendingCameOnline.current && navigator.onLine) {
        setSendAgain((count) => count + 1);
        return;
      }
      connectionError.current = fromConnection;
      setError(
        connectionError.current
          ? e instanceof Error
            ? e.message
            : "Save failed. Your pending changes remain on this device."
          : await saveFailure(e),
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }, [
    conflict,
    forget,
    holdForLoad,
    online,
    owner,
    ready,
    reload,
    restoreQueue,
    saveFailure,
    serial,
    setError,
    transport,
  ]);
  useEffect(() => {
    if (!error) void flush();
  }, [pending, flush, error, sendAgain]);
  // Changes waiting for a load stay out of view: the load shows how
  // Fitness has them.
  const visible = pending.reduce((list, p) => {
    if (p.acknowledgedAt !== undefined) return list;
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
  function latestIn(drafts: Pending[], id: string) {
    const previous = drafts.filter((p) => p.request.id === id).at(-1);
    if (previous)
      return {
        revision: previous.request.revision + 1,
        data: previous.request.data,
      };
    const record = cloud.current.find((r) => r.id === id);
    return { revision: record?.revision ?? 0, data: record?.data ?? null };
  }
  /**
   * The newest readable version of a record on this device. A removed or
   * unknown record has no data. Saving requires a fresh queue read.
   */
  function latest(id: string): { revision: number; data: Entity | null } {
    try {
      return latestIn(readPending(), id);
    } catch {
      return latestIn(queue.current, id);
    }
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
    let drafts: Pending[];
    try {
      drafts = readPending();
    } catch {
      queueUnreadable.current = true;
      setError(draftReadWarning);
      return false;
    }
    const { revision } = latestIn(drafts, id);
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
      at: Math.max(Date.now(), (drafts.at(-1)?.at ?? 0) + 1),
    };
    try {
      localStorage.setItem(prefix + request.operationId, JSON.stringify(item));
    } catch {
      setError(
        "Device storage is full or unavailable. This change was not saved. Free space and retry.",
      );
      return false;
    }
    const problem = restoreQueue();
    if (problem) {
      queue.current = [...drafts, item];
      setPending(queue.current);
    }
    setError(problem);
    return true;
  }
  /**
   * After a first load fails for want of a connection: runs it again at
   * once when the page came back online while it was in flight, and
   * otherwise waits for the page to come back online.
   */
  function openingFailed(error: unknown) {
    const fromConnection = error instanceof TypeError || !navigator.onLine;
    if (fromConnection && cameOnline.current && navigator.onLine) {
      cameOnline.current = false;
      connectionError.current = false;
      void retry();
      return;
    }
    connectionError.current = fromConnection;
  }
  async function retry() {
    const first = !loaded.current;
    if (first) {
      opening.current = true;
      cameOnline.current = false;
    }
    // This load is the refresh a failed pass left due; a refresh another
    // page asks for while it runs stays due.
    const due = needsRefresh.current;
    needsRefresh.current = false;
    try {
      const problem = await reload();
      opening.current = false;
      loaded.current = true;
      connectionError.current = false;
      setReady(true);
      // Reading the queue again picks up drafts a failed read left out.
      setError(problem || restoreQueue());
      return true;
    } catch (e) {
      opening.current = false;
      if (e instanceof LaneClosed) return false;
      if (due) needsRefresh.current = true;
      setError(e instanceof Error ? e.message : "Could not load your account.");
      if (first) openingFailed(e);
      else
        connectionError.current = e instanceof TypeError || !navigator.onLine;
      return false;
    }
  }
  async function useCloud() {
    const id = conflictId.current;
    if (!id) return;
    // Include drafts another tab queued since the last complete read.
    const cached = new Map(
      queue.current.map((item) => [item.request.operationId, item.request.id]),
    );
    let discarded: string[];
    try {
      discarded = pendingKeys().filter((key) => {
        try {
          return readDraft(key)?.request.id === id;
        } catch (error) {
          const start = key.startsWith(prefix) ? prefix : legacyPrefix;
          const recordId = cached.get(key.slice(start.length));
          if (!recordId) throw error;
          return recordId === id;
        }
      });
    } catch {
      queueUnreadable.current = true;
      setError(draftReadWarning);
      return;
    }
    try {
      for (const key of discarded) localStorage.removeItem(key);
    } catch {
      setError(
        "The browser could not discard the draft. Try again when device storage is available.",
      );
      return;
    }
    queue.current = queue.current.filter((p) => p.request.id !== id);
    setPending(queue.current);
    if (await retry()) {
      setEditorReset((value) => value + 1);
      conflictId.current = null;
      setConflict(null);
    }
  }
  function draftExport() {
    const browserDrafts: {
      key: string;
      raw: string | null;
      unreadable?: true;
    }[] = [];
    let keys: string[] = [];
    let unreadable = false;
    try {
      keys = pendingKeys();
    } catch {
      unreadable = true;
    }
    for (const key of keys) {
      try {
        browserDrafts.push({ key, raw: localStorage.getItem(key) });
      } catch {
        browserDrafts.push({ key, raw: null, unreadable: true });
      }
    }
    return JSON.stringify(
      {
        format: "fitness-pending-v1",
        pending: queue.current,
        browserDrafts,
        ...(unreadable ? { unreadable } : {}),
      },
      null,
      2,
    );
  }
  // Tool calls can finish before React renders a queued write or its result.
  const readSaveStatus = useCallback(() => {
    const pending = queue.current.length;
    if (conflictId.current !== null)
      return { status: "conflict" as const, pending };
    if (!navigator.onLine) return { status: "offline" as const, pending };
    if (syncError.current) return { status: "failed" as const, pending };
    if (!loaded.current) return { status: "loading" as const, pending };
    return { status: pending ? "queued" : "up_to_date", pending } as const;
  }, []);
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
    storedContract,
    put,
    latest,
    retry,
    useCloud,
    draftExport,
    readSaveStatus,
    settings: visible.find((r) => r.id === settingsId)?.data,
  };
}
export type Sync = ReturnType<typeof useSync>;
