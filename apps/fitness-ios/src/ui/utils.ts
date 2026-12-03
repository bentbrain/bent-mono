import { clsx } from "clsx";
import type { ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/*
 * tailwind-merge learns the theme names global.css adds, so `rounded-card`
 * replaces `rounded-full` and `text-2xs` (a size) never replaces
 * `text-foreground` (a colour). Uniwind's `border-continuous` sets the
 * corner curve, so it keeps the border colour beside it.
 */
const merge = extendTailwindMerge<"border-curve">({
  extend: {
    classGroups: {
      "border-curve": ["border-continuous"],
    },
    theme: {
      radius: ["group", "card", "control"],
      text: ["3xs", "2xs"],
    },
  },
});

/** Merges class names, later utilities winning over earlier ones. */
export function cn(...values: ClassValue[]) {
  return merge(clsx(values));
}
