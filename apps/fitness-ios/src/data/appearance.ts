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
const listeners = new Set<() => void>();

function read(): ThemePreference {
  try {
    return themePreference(deviceValues.get(key));
  } catch {
    // Without the database the app follows the device.
    return "system";
  }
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
    state = { theme: next, unsaved: !saved };
    Uniwind.setTheme(next);
    for (const listener of listeners) listener();
    return saved;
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
