import { describe, expect, test } from "bun:test";
import {
  appearanceCopy,
  themeChoices,
  themePreference,
} from "../src/appearance";

describe("appearance", () => {
  test("offers System, Light and Dark in that order", () => {
    expect(themeChoices.map(({ label }) => label)).toEqual([
      "System",
      "Light",
      "Dark",
    ]);
  });

  test("names where the choice applies", () => {
    expect(appearanceCopy.note("on this iPhone")).toBe(
      "System follows your device's light or dark setting. The choice applies on this iPhone.",
    );
  });

  test("follows the device for a missing or unknown value", () => {
    expect(themePreference("dark")).toBe("dark");
    expect(themePreference("light")).toBe("light");
    expect(themePreference(null)).toBe("system");
    expect(themePreference("sepia")).toBe("system");
  });
});
