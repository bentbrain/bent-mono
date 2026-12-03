import { createContext, useContext, useSyncExternalStore } from "react";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";

/** The Appearance setting: follow the device, or always light or dark. */
export type ThemePreference = "system" | "light" | "dark";
export type Appearance = "light" | "dark";

/** The cookie that keeps the Appearance setting for the server's render. */
const themeCookie = "fitness-theme";

/** The browser bar colour behind the header in each appearance. */
export const themeColors: Record<Appearance, string> = {
  light: "#141612",
  dark: "#1c2016",
};

function preference(value: string | undefined): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

/** Reads the Appearance setting from the request's cookie, or the page's. */
export const readThemePreference = createIsomorphicFn()
  .server(() => preference(getCookie(themeCookie)))
  .client(() =>
    preference(
      document.cookie
        .split("; ")
        .find((entry) => entry.startsWith(`${themeCookie}=`))
        ?.slice(themeCookie.length + 1),
    ),
  );

/** The class <html> carries for a setting: none follows the device. */
export function themeClass(theme: ThemePreference) {
  return theme === "system" ? undefined : theme;
}

/** The Appearance setting and how to change it. The root route provides it. */
export const ThemePreferenceContext = createContext<{
  theme: ThemePreference;
  change: (theme: ThemePreference) => void;
}>({ theme: "system", change: saveThemePreference });

/** The Appearance setting the page shows now. */
export function useThemePreference() {
  return useContext(ThemePreferenceContext).theme;
}

/** Changes the Appearance setting without reloading the page's data. */
export function useChangeThemePreference() {
  return useContext(ThemePreferenceContext).change;
}

const changeEvent = "fitness-theme-change";

/**
 * Saves the Appearance setting for a year and applies it to the page at
 * once, so the next server render matches what the person sees now.
 */
export function saveThemePreference(theme: ThemePreference) {
  document.cookie =
    theme === "system"
      ? `${themeCookie}=; Path=/; Max-Age=0; SameSite=Lax`
      : `${themeCookie}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  const name = themeClass(theme);
  if (name) root.classList.add(name);
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  )) {
    const scheme = meta.dataset.scheme === "dark" ? "dark" : "light";
    meta.content = themeColors[theme === "system" ? scheme : theme];
  }
  window.dispatchEvent(new Event(changeEvent));
}

const darkQuery = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void) {
  const media = matchMedia(darkQuery);
  media.addEventListener("change", onChange);
  window.addEventListener(changeEvent, onChange);
  return () => {
    media.removeEventListener("change", onChange);
    window.removeEventListener(changeEvent, onChange);
  };
}

function current(): Appearance {
  const root = document.documentElement.classList;
  if (root.contains("dark")) return "dark";
  if (root.contains("light")) return "light";
  return matchMedia(darkQuery).matches ? "dark" : "light";
}

/**
 * The appearance the page shows now, for drawings that CSS can't recolour,
 * such as Ket's animation. The server's render assumes light.
 */
export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, current, () => "light");
}
