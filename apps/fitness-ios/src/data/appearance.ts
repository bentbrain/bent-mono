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
let current: ThemePreference | undefined;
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
  get(): ThemePreference {
    current ??= read();
    return current;
  },
  /**
   * Applies the choice at once and saves it for the next launch. Returns
   * false when the save fails; the choice then lasts until the app closes.
   */
  set(next: ThemePreference): boolean {
    current = next;
    Uniwind.setTheme(next);
    for (const listener of listeners) listener();
    try {
      deviceValues.set(key, next);
      return true;
    } catch {
      return false;
    }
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
  Uniwind.setTheme(appearance.get());
}

/** The Appearance setting, updated when it changes. */
export function useAppearance() {
  return useSyncExternalStore(appearance.subscribe, appearance.get);
}
