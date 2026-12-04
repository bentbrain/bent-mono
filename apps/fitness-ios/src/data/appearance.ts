import { useSyncExternalStore } from "react";
import { themePreference } from "@bent/fitness-contracts/appearance";
import type { ThemePreference } from "@bent/fitness-contracts/appearance";
import { Uniwind } from "uniwind";
import { deviceValues } from "./storage";

/*
 * The Appearance setting on this iPhone, kept for every account. Uniwind
 * applies it through React Native's Appearance, so native headers, tab
 * bars, sheets, controls and the status bar follow it with the screens.
 */

const key = "appearance";

/** The choice in use, and whether saving it for the next launch failed. */
export type AppearanceState = { theme: ThemePreference; unsaved: boolean };

let state: AppearanceState | undefined;
// Set while the saved choice couldn't be read and no choice has been made
// since, so a later read can still apply it.
let readFailed = false;
const listeners = new Set<() => void>();

function read(): ThemePreference {
  try {
    const saved = themePreference(deviceValues.get(key));
    readFailed = false;
    return saved;
  } catch {
    // Without the database the app follows the device until a read works.
    readFailed = true;
    return "system";
  }
}

function notify() {
  for (const listener of listeners) listener();
}

export const appearance = {
  get(): AppearanceState {
    state ??= { theme: read(), unsaved: false };
    return state;
  },
  /**
   * Applies the choice at once and saves it for the next launch. Returns
   * false when the save fails; the choice then lasts until the app closes.
   */
  set(next: ThemePreference): boolean {
    let saved = true;
    try {
      deviceValues.set(key, next);
    } catch {
      saved = false;
    }
    readFailed = false;
    state = { theme: next, unsaved: !saved };
    Uniwind.setTheme(next);
    notify();
    return saved;
  },
  /**
   * Reads the saved choice again when the read at launch failed and no
   * choice has been made since, and applies it once it can be read.
   */
  retry() {
    if (!readFailed) return;
    const theme = read();
    if (readFailed || theme === state?.theme) return;
    state = { theme, unsaved: false };
    Uniwind.setTheme(theme);
    notify();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** Applies the saved choice; the app calls it before its first screen. */
export function applySavedAppearance() {
  Uniwind.setTheme(appearance.get().theme);
}

/** The Appearance setting and its save state, updated when they change. */
export function useAppearance() {
  return useSyncExternalStore(appearance.subscribe, appearance.get);
}
