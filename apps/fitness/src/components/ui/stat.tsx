import type { ComponentProps } from "react";
import { cn } from "@bent/ui/utils";

/*
 * A labelled figure, such as sessions done this week, as a term and its
 * description inside a `<dl>`. Wrap each pair in one element, such as a Card.
 */

export function StatLabel({ className, ...props }: ComponentProps<"dt">) {
  return (
    <dt
      data-slot="stat-label"
      className={cn(
        "m-0 text-eyebrow text-muted-foreground uppercase in-data-[tone=ink]:text-ink-muted",
        className,
      )}
      {...props}
    />
  );
}

export function StatValue({ className, ...props }: ComponentProps<"dd">) {
  return (
    <dd
      data-slot="stat-value"
      className={cn(
        "m-0 grid gap-3 text-meta text-muted-foreground in-data-[tone=ink]:text-ink-muted",
        className,
      )}
      {...props}
    />
  );
}

/** The figure in large tabular numbers, with its unit or context after it. */
export function StatFigure({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="stat-figure"
      className={cn(
        "flex flex-wrap items-baseline gap-x-1.5 tabular-nums [&_strong]:text-3xl [&_strong]:leading-none [&_strong]:font-extrabold [&_strong]:tracking-tight [&_strong]:text-foreground in-data-[tone=ink]:[&_strong]:text-ink-foreground",
        className,
      )}
      {...props}
    />
  );
}
