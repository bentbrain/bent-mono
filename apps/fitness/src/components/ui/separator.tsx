import type { ComponentProps } from "react";
import { Separator as SdkSeparator } from "@ui-sdk/react/separator";
import { cn } from "@bent/ui/utils";

/**
 * A UI SDK dividing line. It's decorative unless it separates sections a
 * reader should hear as separate.
 */
export function Separator({
  className,
  decorative = true,
  ...props
}: ComponentProps<typeof SdkSeparator> & { className?: string }) {
  return (
    <SdkSeparator
      data-slot="separator"
      decorative={decorative}
      className={cn(
        "shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:w-px data-[orientation=vertical]:self-stretch",
        className,
      )}
      {...props}
    />
  );
}
