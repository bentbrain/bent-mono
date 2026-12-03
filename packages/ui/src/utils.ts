import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Tailwind class merging that knows the bent.build type scale and shadows,
 * so `text-meta` and a text colour such as `text-muted-foreground` both stay.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: [
        "page-title",
        "section-title",
        "card-title",
        "body",
        "meta",
        "eyebrow",
      ],
      shadow: ["card", "lift"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
