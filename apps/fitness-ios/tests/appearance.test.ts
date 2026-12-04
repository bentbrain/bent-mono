import { beforeEach, describe, expect, mock, test } from "bun:test";
import type * as AppearanceModule from "../src/data/appearance";

// The device table, which fails to read and write while `broken` is set.
const saved = new Map<string, string>();
let broken = true;
const applied: string[] = [];

void mock.module("uniwind", () => ({ Uniwind: { setTheme: (theme: string) => applied.push(theme) } }));
void mock.module("../src/data/storage", () => ({
  deviceValues: {
    get(key: string) {
      if (broken) throw new Error("The database could not be opened.");
      return saved.get(key) ?? null;
    },
    set(key: string, value: string) {
      if (broken) throw new Error("The database could not be opened.");
      saved.set(key, value);
    },
  },
}));

/** A fresh copy of the store, as at launch. */
let launches = 0;
function launch() {
  launches += 1;
  return import(`../src/data/appearance.ts?launch=${launches}`) as Promise<typeof AppearanceModule>;
}

beforeEach(() => {
  saved.clear();
  saved.set("appearance", "dark");
  broken = true;
  applied.length = 0;
});

describe("the saved Appearance choice", () => {
  test("applies once the database can be read after a failed read at launch", async () => {
    const { appearance, applySavedAppearance } = await launch();
    applySavedAppearance();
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

  test("a choice made after a failed read stays when it can't be saved, and a later read doesn't replace it", async () => {
    const { appearance, applySavedAppearance } = await launch();
    applySavedAppearance();
    expect(appearance.get()).toEqual({ theme: "system", unsaved: false });

    expect(appearance.set("light")).toBe(false);
    expect(appearance.get()).toEqual({ theme: "light", unsaved: true });

    broken = false;
    appearance.retry();
    expect(appearance.get()).toEqual({ theme: "light", unsaved: true });
    expect(applied).toEqual(["system", "light"]);
  });
});
