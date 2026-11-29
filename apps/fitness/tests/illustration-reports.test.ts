import { expect, test } from "bun:test";
import { printable } from "../src/server/illustration-reports";

test("owner output prints notes on one line without control characters", () => {
  expect(printable("The bar is missing")).toBe("The bar is missing");
  expect(printable("Arms bend\nsquat 29e7c9a82d (current sheet)")).toBe(
    "Arms bend\\u{000a}squat 29e7c9a82d (current sheet)",
  );
  expect(printable("\u001b[2Jcleared‮evil ")).toBe(
    "\\u{001b}[2Jcleared\\u{202e}evil\\u{2028}",
  );
  expect(printable("Knees cave in 🏋️ é")).toBe("Knees cave in 🏋️ é");
});
