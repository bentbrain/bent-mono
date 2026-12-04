import type { ComponentProps } from "react";
import {
  AlertDialogBackdrop,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { cn } from "@bent/ui/utils";

/**
 * A UI SDK alert dialog that asks the person one question, centred on the
 * screen and 440px wide at most. UI SDK parts set their own `data-slot`,
 * such as `alert-dialog-content`.
 */
export function ConfirmBackdrop({
  className,
  ...props
}: ComponentProps<typeof AlertDialogBackdrop> & { className?: string }) {
  return (
    <AlertDialogBackdrop
      className={cn("fixed inset-0 bg-backdrop backdrop-blur-[2px]", className)}
      {...props}
    />
  );
}

export function ConfirmContent<Payload>({
  className,
  ...props
}: ComponentProps<typeof AlertDialogContent<Payload>> & {
  className?: string;
}) {
  return (
    <AlertDialogContent<Payload>
      className={cn(
        "fixed inset-0 m-auto h-fit w-[min(440px,calc(100%-2*var(--gutter)))] rounded-lg border-0 bg-card p-5 text-foreground shadow-lift",
        className,
      )}
      {...props}
    />
  );
}

export function ConfirmTitle({
  className,
  ...props
}: ComponentProps<typeof AlertDialogTitle> & { className?: string }) {
  return (
    <AlertDialogTitle
      className={cn("mt-0 mb-2 text-[1.15rem]", className)}
      {...props}
    />
  );
}

export function ConfirmDescription({
  className,
  ...props
}: ComponentProps<typeof AlertDialogDescription> & { className?: string }) {
  return (
    <AlertDialogDescription
      className={cn("mt-0 mb-[18px] text-secondary-foreground", className)}
      {...props}
    />
  );
}

/** The answers, at the end of the dialog's last line. */
export function ConfirmActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="confirm-actions"
      className={cn("flex justify-end gap-2", className)}
      {...props}
    />
  );
}
