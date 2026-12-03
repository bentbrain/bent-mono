import { cva } from "class-variance-authority";

/**
 * Text that links or acts in place, for a UI SDK Button rendered as a
 * link. `inline` sits in a sentence; `standalone` stands on its own line
 * with a 44px touch target.
 */
export const textLinkVariants = cva(
  "rounded-sm font-semibold text-emphasis underline decoration-1 underline-offset-3 transition-colors hover:decoration-2 in-data-[tone=ink]:text-volt",
  {
    variants: {
      kind: {
        inline: "",
        standalone:
          "inline-flex min-h-11 w-fit items-center gap-1.5 no-underline hover:underline",
      },
    },
    defaultVariants: { kind: "inline" },
  },
);
