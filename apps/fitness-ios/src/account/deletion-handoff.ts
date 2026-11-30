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
