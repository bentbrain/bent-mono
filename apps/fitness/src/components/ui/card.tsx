import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@bent/ui/utils";

/**
 * A surface that groups related content. `ink` is the hero panel: ink in
 * light mode, a raised panel with a volt edge in dark mode.
 */
export const cardVariants = cva(
  "flex flex-col gap-4 rounded-lg border p-4 sm:p-5",
  {
    variants: {
      tone: {
        default: "border-border bg-card text-card-foreground shadow-card",
        ink: "border-ink-border bg-ink text-ink-foreground shadow-lift",
        accent: "border-accent-border bg-accent text-accent-foreground",
      },
    },
    defaultVariants: { tone: "default" },
  },
);

export function Card({
  className,
  tone,
  as: Element = "div",
  ...props
}: Omit<ComponentProps<"div">, "ref"> &
  VariantProps<typeof cardVariants> & {
    /** The element the card renders as, such as `section` for a titled region. */
    as?: "div" | "section" | "article" | "aside";
  }) {
  return (
    <Element
      data-slot="card"
      data-tone={tone ?? "default"}
      className={cn(cardVariants({ tone }), className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "grid auto-rows-min items-start gap-1 has-data-[slot=card-action]:grid-cols-[1fr_auto]",
        className,
      )}
      {...props}
    />
  );
}

/** The card's heading. Pick the level that fits the page's outline. */
export function CardTitle({
  className,
  level: Heading = "h3",
  ...props
}: ComponentProps<"h3"> & { level?: "h1" | "h2" | "h3" | "h4" }) {
  return (
    <Heading
      data-slot="card-title"
      className={cn("m-0 text-card-title", className)}
      {...props}
    />
  );
}

export function CardDescription({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      data-slot="card-description"
      className={cn(
        "m-0 text-meta text-muted-foreground in-data-[tone=ink]:text-ink-muted",
        className,
      )}
      {...props}
    />
  );
}

export function CardAction({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className,
      )}
      {...props}
    />
  );
}

export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("grid grid-cols-1 gap-3", className)}
      {...props}
    />
  );
}

export function CardFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex flex-wrap items-center gap-2", className)}
      {...props}
    />
  );
}
