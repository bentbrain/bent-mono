import { useSyncExternalStore } from 'react';

export interface Draft {
  text: string;
  // Messages the thread showed when this text was started, or null until it has loaded.
  seen: ReadonlySet<string> | null;
  // The action in progress, so a reopened thread can't repeat it.
  pending: string;
}
const empty: Draft = { text: '', seen: null, pending: '' };

// Unsent text and actions in progress outlive the panel showing them, which closes whenever
// someone minimizes the toolbar or opens another thread.
export function createDrafts() {
  const entries = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: (key: string): Draft => entries.get(key) ?? empty,
    update(key: string, change: Partial<Draft>) {
      const next = { ...(entries.get(key) ?? empty), ...change };
      if (next.text || next.pending) entries.set(key, next);
      else entries.delete(key);
      notify();
    },
    clear() {
      entries.clear();
      notify();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type Drafts = ReturnType<typeof createDrafts>;

export function useDraft(drafts: Drafts, key: string): Draft {
  return useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
}

// Posts a reply and clears it from the composer. A failed reply keeps its text.
export async function postDraft<T>(
  drafts: Drafts,
  key: string,
  post: (body: string) => Promise<T>,
): Promise<T> {
  const posted = await post(drafts.get(key).text);
  drafts.update(key, { text: '' });
  return posted;
}
