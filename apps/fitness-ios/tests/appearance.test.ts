import { beforeEach, describe, expect, mock, test } from "bun:test";

// The store's module also builds the app's own store, so its native
// dependencies are replaced to load it.
void mock.module("uniwind", () => ({ Uniwind: { setTheme: () => undefined } }));
void mock.module("../src/data/storage", () => ({ deviceValues: { get: () => null, set: () => undefined } }));
const { appearanceStore } = await import("../src/data/appearance");

// Device values that fail to read and write while `broken` is set.
const saved = new Map<string, string>();
let broken = true;
const storage = {
  get(key: string) {
    if (broken) throw new Error("The database could not be opened.");
    return saved.get(key) ?? null;
  },
  set(key: string, value: string) {
    if (broken) throw new Error("The database could not be opened.");
    saved.set(key, value);
  },
};
const applied: string[] = [];

/** A store as at launch, with its saved choice applied. */
function launch() {
  const store = appearanceStore(storage, (theme) => applied.push(theme));
  applied.push(store.get().theme);
  return store;
}

beforeEach(() => {
  saved.clear();
  saved.set("appearance", "dark");
  broken = true;
  applied.length = 0;
});

describe("the saved Appearance choice", () => {
  test("applies once the database can be read after a failed read at launch", () => {
    const appearance = launch();
    expect(appearance.get()).toEqual({ theme: "system", unsaved: false });
    expect(applied).toEqual(["system"]);

    // Still unreadable: nothing changes.
    appearance.retry();
    expect(appearance.get().theme).toBe("system");

    let changes = 0;
    const stop = appearance.subscribe(() => (changes += 1));
    broken = false;
    appearance.retry();
    expect(appearance.get()).toEqual({ theme: "dark", unsaved: false });
    expect(applied).toEqual(["system", "dark"]);
    expect(changes).toBe(1);

    // Once read, retrying reads nothing more.
    saved.set("appearance", "light");
    appearance.retry();
    expect(appearance.get().theme).toBe("dark");
    stop();
  });

  test("a choice made after a failed read stays when it can't be saved, and a later read doesn't replace it", () => {
    const appearance = launch();
    expect(appearance.get()).toEqual({ theme: "system", unsaved: false });

    expect(appearance.set("light")).toBe(false);
    expect(appearance.get()).toEqual({ theme: "light", unsaved: true });

    broken = false;
    appearance.retry();
    expect(appearance.get()).toEqual({ theme: "light", unsaved: true });
    expect(applied).toEqual(["system", "light"]);
  });

  test("reads the saved choice at launch when the database opens", () => {
    broken = false;
    const appearance = launch();
    expect(appearance.get()).toEqual({ theme: "dark", unsaved: false });
    expect(appearance.set("light")).toBe(true);
    expect(saved.get("appearance")).toBe("light");
    expect(applied).toEqual(["dark", "light"]);
  });
});
