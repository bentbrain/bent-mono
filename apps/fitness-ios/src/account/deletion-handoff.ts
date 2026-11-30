export type DeletionHandoff = { owner: string; state: string };

type Store = {
  read(owner: string): DeletionHandoff | null;
  save(handoff: DeletionHandoff): void;
  remove(handoff: DeletionHandoff): void;
};

/** Keeps a receipt across browser dismissal, token expiry and process restarts. */
export async function runDeletionHandoff(
  owner: string,
  {
    store,
    newState,
    confirm,
    clear,
  }: {
    store: Store;
    newState: () => string;
    confirm: (handoff: DeletionHandoff) => Promise<boolean>;
    clear: (owner: string) => Promise<boolean>;
  },
) {
  let handoff = store.read(owner);
  if (!handoff) {
    handoff = { owner, state: newState() };
    store.save(handoff);
  }
  if ((await confirm(handoff)) && (await clear(owner))) store.remove(handoff);
}

/** Keeps recovery available when any part of clearing the iPhone fails. */
export async function clearDeletionCopy(
  removeLocal: () => Promise<void>,
  removeWidget: () => Promise<"saved" | "cleared" | "unchanged" | "failed">,
) {
  const [widget] = await Promise.all([removeWidget(), removeLocal()]);
  if (widget === "failed") throw new Error("The widget still shows account data. Try again.");
  return true;
}
