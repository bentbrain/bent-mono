import type { ComponentProps } from "react";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { cn } from "@bent/ui/utils";

/**
 * A UI SDK dialog shown as a sheet: from the bottom edge on phones, centred
 * from 640px. Put a `SheetHeader` and the content inside `SheetContent`.
 * UI SDK parts set their own `data-slot`, such as `dialog-content`.
 */
export function SheetBackdrop({
  className,
  ...props
}: ComponentProps<typeof DialogBackdrop> & { className?: string }) {
  return (
    <DialogBackdrop
      className={cn("fixed inset-0 bg-backdrop backdrop-blur-[2px]", className)}
      {...props}
    />
  );
}

export function SheetContent({
  className,
  ...props
}: ComponentProps<typeof DialogContent> & { className?: string }) {
  return (
    <DialogContent
      className={cn(
        "fixed inset-x-0 top-auto bottom-0 m-0 mx-auto h-fit max-h-[92dvh] w-full max-w-[42.5rem] scroll-pt-16 overflow-y-auto overscroll-contain rounded-t-xl border-0 bg-card p-0 wrap-anywhere text-card-foreground shadow-lift sm:inset-0 sm:m-auto sm:max-h-[88dvh] sm:rounded-xl",
        className,
      )}
      {...props}
    />
  );
}

/** The sheet's title bar. It stays at the top while the sheet scrolls. */
export function SheetHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        "sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-gutter py-3",
        className,
      )}
      {...props}
    />
  );
}

export function SheetTitle({
  className,
  ...props
}: ComponentProps<typeof DialogTitle> & { className?: string }) {
  return (
    <DialogTitle
      className={cn("m-0 text-section-title", className)}
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: ComponentProps<typeof DialogDescription> & { className?: string }) {
  return (
    <DialogDescription
      className={cn("m-0 text-meta text-muted-foreground", className)}
      {...props}
    />
  );
}

export function SheetBody({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-body"
      className={cn(
        "grid gap-4 px-gutter pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    />
  );
}

/** Classes for the sheet's round close button, a small outline icon button. */
export const sheetCloseClass =
  "grid size-9 flex-none place-items-center rounded-full bg-muted text-foreground transition-colors hover:bg-secondary";
