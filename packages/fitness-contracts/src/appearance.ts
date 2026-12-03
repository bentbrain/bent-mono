/** The Appearance setting: follow the device, or always light or dark. */
export type ThemePreference = "system" | "light" | "dark";

/** The Appearance choices, in the order both apps show them. */
export const themeChoices: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** The Appearance section's wording; `place` is where the choice is kept. */
export const appearanceCopy = {
  title: "Appearance",
  label: "Theme",
  note: (place: "in this browser" | "on this iPhone") =>
    `System follows your device's light or dark setting. The choice applies ${place}.`,
};

/** A saved Appearance setting; anything unrecognised follows the device. */
export function themePreference(
  value: string | null | undefined,
): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}
