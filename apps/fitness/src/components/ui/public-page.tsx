import type { ComponentProps, ReactNode } from "react";
import { cn } from "@bent/ui/utils";

/**
 * A signed-out page, such as the landing page or account deletion: one
 * centred column, 720px at most, with its content in the middle of the
 * screen. Buttons that sit directly in it take `justify-self-start`.
 */
export function PublicPage({ className, ...props }: ComponentProps<"main">) {
  return (
    <main
      data-slot="public-page"
      className={cn(
        "mx-auto grid min-h-dvh max-w-[720px] content-center gap-[18px] px-gutter py-8",
        className,
      )}
      {...props}
    />
  );
}

/** The signed-out page's heading, larger than a screen's title. */
export function PublicTitle({ className, ...props }: ComponentProps<"h1">) {
  return (
    <h1
      data-slot="public-title"
      className={cn("m-0 text-[length:clamp(2.25rem,9vw,3.5rem)]", className)}
      {...props}
    />
  );
}

/** A paragraph on a signed-out page. */
export function PublicText({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      data-slot="public-text"
      className={cn("m-0 max-w-[52ch] text-secondary-foreground", className)}
      {...props}
    />
  );
}

/**
 * The bent/fitness wordmark in monospace, with the slash in the emphasis
 * colour unless `slash` is false. `before` sits ahead of it, such as Ket.
 */
export function Wordmark({
  className,
  slash = true,
  before,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  slash?: boolean;
  before?: ReactNode;
}) {
  return (
    <div
      data-slot="wordmark"
      className={cn(
        "font-mono text-base font-[650] tracking-[-0.04em] text-foreground no-underline",
        before && "inline-flex items-center",
        className,
      )}
      {...props}
    >
      {before}
      bent
      {slash ? <span className="px-0.5 text-emphasis">/</span> : "/"}
      fitness
    </div>
  );
}

/** A row of buttons that wraps onto more lines when it runs out of room. */
export function ActionRow({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="action-row"
      className={cn("flex flex-wrap items-center gap-[0.65rem]", className)}
      {...props}
    />
  );
}

/**
 * A UI SDK Button without an appearance, rendered as a link that stands on
 * its own line in the surrounding text colour, with a 44px touch target.
 */
export const plainLinkClass =
  "inline-flex min-h-11 items-center gap-1.5 font-semibold no-underline hover:underline";

/** Classes for an outline Button that deletes the account, in the missed colour. */
export const deleteAccountClass = "border-current text-missed-soft-foreground";
