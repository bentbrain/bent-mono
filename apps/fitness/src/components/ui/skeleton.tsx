import type { ComponentProps } from "react";
import { cn } from "@bent/ui/utils";

/**
 * A placeholder block with the size of the content it stands for. Screen
 * readers skip it; say what is loading in the surrounding text or a status.
 */
export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-secondary", className)}
      {...props}
    />
  );
}
