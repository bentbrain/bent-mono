import type { ComponentProps, ReactNode } from "react";
import type { KetExpression } from "@bent/fitness-contracts/ket";
import { cn } from "@bent/ui/utils";
import { Ket } from "../ket";

/**
 * A screen's root. Sections sit 32px apart, and long words wrap rather
 * than widen the page.
 */
export function Page({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      data-slot="page"
      className={cn("grid min-w-0 gap-8 wrap-anywhere", className)}
      {...props}
    />
  );
}

/** The title block at the top of a screen, with actions beside it from 640px. */
export function PageHeader({ className, ...props }: ComponentProps<"header">) {
  return (
    <header
      data-slot="page-header"
      className={cn(
        "grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The screen's heading, with Ket beside it when `ket` is given. Navigation
 * moves focus here.
 */
export function PageTitle({
  className,
  children,
  ket,
  eyebrow,
  description,
}: {
  className?: string;
  children: ReactNode;
  ket?: KetExpression | "default";
  eyebrow?: ReactNode;
  description?: ReactNode;
}) {
  return (
    <div
      data-slot="page-title"
      className={cn("flex min-w-0 items-center gap-3 sm:gap-4", className)}
    >
      {ket && (
        <Ket
          expression={ket === "default" ? undefined : ket}
          motion
          continuous
          size={68}
        />
      )}
      <div className="grid min-w-0 gap-1">
        {eyebrow && (
          <p
            data-slot="page-eyebrow"
            className="m-0 text-eyebrow text-emphasis uppercase"
          >
            {eyebrow}
          </p>
        )}
        <h1 className="m-0 text-page-title text-balance">{children}</h1>
        {description && (
          <p
            data-slot="page-description"
            className="m-0 max-w-prose text-body text-muted-foreground"
          >
            {description}
          </p>
        )}
      </div>
    </div>
  );
}

export function PageActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="page-actions"
      className={cn("flex flex-wrap items-center gap-2", className)}
      {...props}
    />
  );
}

/** A link back to the screen this one belongs to, above the title. */
export const backLinkClass =
  "-ml-2 inline-flex min-h-10 w-fit items-center gap-1 rounded-full py-1 pr-3 pl-1.5 text-[0.9375rem] font-semibold text-foreground no-underline transition-colors hover:bg-accent hover:text-accent-foreground";
