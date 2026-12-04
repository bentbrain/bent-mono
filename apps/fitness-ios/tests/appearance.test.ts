import { describe, expect, mock, test } from "bun:test";

// The device table, which fails to read while `broken` is set.
const saved = new Map<string, string>([["appearance", "dark"]]);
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
const { appearance, applySavedAppearance } = await import("../src/data/appearance");

describe("the saved Appearance choice", () => {
  test("applies once the database can be read after a failed read at launch", () => {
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

  test("a choice that couldn't be saved stays for the session, and a later read doesn't replace it", () => {
    broken = true;
    expect(appearance.set("light")).toBe(false);
    expect(appearance.get()).toEqual({ theme: "light", unsaved: true });
    broken = false;
    saved.set("appearance", "dark");
    appearance.retry();
    expect(appearance.get()).toEqual({ theme: "light", unsaved: true });
  });
});
