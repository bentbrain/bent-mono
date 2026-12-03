import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@bent/ui/utils";

/** A notice in the page. Give `role="alert"` to one that needs attention now. */
export const alertVariants = cva(
  "grid w-full gap-2 rounded-lg border px-4 py-3 text-body",
  {
    variants: {
      variant: {
        default: "border-border bg-card text-card-foreground",
        missed:
          "border-missed-border bg-missed-soft text-missed-soft-foreground",
        done: "border-done-border bg-done-soft text-done-soft-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Alert({
  className,
  variant,
  ...props
}: ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

export function AlertTitle({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      data-slot="alert-title"
      className={cn("m-0 font-semibold", className)}
      {...props}
    />
  );
}

export function AlertDescription({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn("grid gap-2 [&_p]:m-0", className)}
      {...props}
    />
  );
}
