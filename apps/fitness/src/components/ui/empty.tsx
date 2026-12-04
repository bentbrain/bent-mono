import type { ComponentProps } from "react";
import { cn } from "@bent/ui/utils";

/** What a list or screen shows before it has anything in it. */
export function Empty({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="empty"
      className={cn(
        "grid justify-items-center gap-3 rounded-lg border border-dashed border-border-strong bg-card/60 px-4 py-8 text-center sm:px-6",
        className,
      )}
      {...props}
    />
  );
}

export function EmptyMedia({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-media"
      className={cn(
        "grid size-12 place-items-center rounded-full bg-accent text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function EmptyTitle({
  className,
  level: Heading = "h3",
  ...props
}: ComponentProps<"h3"> & { level?: "h2" | "h3" }) {
  return (
    <Heading
      data-slot="empty-title"
      className={cn("m-0 text-card-title", className)}
      {...props}
    />
  );
}

export function EmptyDescription({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      data-slot="empty-description"
      className={cn(
        "m-0 max-w-prose text-meta text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function EmptyContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-content"
      className={cn("flex flex-wrap justify-center gap-2", className)}
      {...props}
    />
  );
}
