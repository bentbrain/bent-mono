import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@bent/ui/utils";

/** A titled group of content on a screen. */
export function Section({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      data-slot="section"
      className={cn("grid min-w-0 content-start gap-3", className)}
      {...props}
    />
  );
}

/** The section's title and description, with an action at the end. */
export function SectionHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="section-header"
      className={cn(
        "flex flex-wrap items-end justify-between gap-x-4 gap-y-1",
        className,
      )}
      {...props}
    />
  );
}

const sectionTitleVariants = cva("m-0", {
  variants: {
    size: {
      default: "text-section-title",
      card: "text-card-title",
      /** A list's title: a small uppercase label above its rows. */
      eyebrow: "text-eyebrow text-muted-foreground uppercase",
    },
  },
  defaultVariants: { size: "default" },
});

/** The section's heading. Pick the level that fits the page's outline. */
export function SectionTitle({
  className,
  level: Heading = "h2",
  size,
  ...props
}: ComponentProps<"h2"> & {
  level?: "h2" | "h3";
} & VariantProps<typeof sectionTitleVariants>) {
  return (
    <Heading
      data-slot="section-title"
      className={cn(sectionTitleVariants({ size }), className)}
      {...props}
    />
  );
}

export function SectionDescription({
  className,
  ...props
}: ComponentProps<"p">) {
  return (
    <p
      data-slot="section-description"
      className={cn(
        "m-0 basis-full text-meta text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}
