import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@bent/ui/utils";

/** A list of rows in one card, with a line between rows. */
export function ItemGroup({
  className,
  ordered = false,
  ...props
}: Omit<ComponentProps<"ul">, "ref"> & {
  /** Renders an ordered list, for rows whose order means something. */
  ordered?: boolean;
}) {
  const List = ordered ? "ol" : "ul";
  return (
    <List
      data-slot="item-group"
      className={cn(
        "m-0 grid list-none divide-y divide-border overflow-hidden rounded-lg border border-border bg-card p-0 text-card-foreground shadow-card",
        className,
      )}
      {...props}
    />
  );
}

export const itemVariants = cva(
  "flex min-h-14 min-w-0 items-center gap-3 px-4 py-3",
  {
    variants: {
      size: {
        default: "",
        sm: "min-h-11 py-2",
      },
    },
    defaultVariants: { size: "default" },
  },
);

/** One row: media, content and actions. */
export function Item({
  className,
  size,
  ...props
}: ComponentProps<"li"> & VariantProps<typeof itemVariants>) {
  return (
    <li
      data-slot="item"
      className={cn(itemVariants({ size }), className)}
      {...props}
    />
  );
}

export function ItemMedia({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="item-media"
      className={cn("flex flex-none items-center", className)}
      {...props}
    />
  );
}

export function ItemContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn("grid min-w-0 flex-1 gap-0.5", className)}
      {...props}
    />
  );
}

export function ItemTitle({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      data-slot="item-title"
      className={cn("m-0 font-semibold wrap-anywhere", className)}
      {...props}
    />
  );
}

export function ItemDescription({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      data-slot="item-description"
      className={cn("m-0 text-meta text-muted-foreground", className)}
      {...props}
    />
  );
}

export function ItemActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="item-actions"
      className={cn("flex flex-none items-center gap-2", className)}
      {...props}
    />
  );
}
