import { describe, expect, test } from "bun:test";
import { cn } from "../src/ui/utils";

describe("cn", () => {
  test("keeps the border colour beside the continuous corner curve", () => {
    expect(cn("border border-input-border border-continuous")).toBe("border border-input-border border-continuous");
    expect(cn("rounded-card border-continuous", "border border-border")).toBe(
      "rounded-card border-continuous border border-border",
    );
    expect(cn("border border-border border-continuous", "border-circular")).toBe(
      "border border-border border-circular",
    );
  });

  test("lets a later radius or colour replace an earlier one", () => {
    expect(cn("rounded-full", "rounded-card")).toBe("rounded-card");
    expect(cn("bg-card", "bg-ink")).toBe("bg-ink");
    expect(cn("border-border", "border-primary-line")).toBe("border-primary-line");
  });

  test("keeps a theme text size beside a text colour", () => {
    expect(cn("text-2xs text-foreground", "text-3xs")).toBe("text-foreground text-3xs");
  });
});
