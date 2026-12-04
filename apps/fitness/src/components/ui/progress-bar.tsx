import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@bent/ui/utils";

const fillVariants = cva("block h-full rounded-full transition-[width]", {
  variants: {
    tone: {
      default: "bg-meter-fill",
      done: "bg-done",
      missed: "bg-missed",
    },
  },
  defaultVariants: { tone: "default" },
});

/**
 * A decorative bar for a fraction the text beside it already states. Use
 * Meter from @bent/ui/sdk/meter when the bar is the only place the value
 * shows. The fill is volt on an ink track; inside an ink card the track
 * lightens so it stays visible.
 */
export function ProgressBar({
  value,
  className,
  tone,
}: {
  /** From 0 to 1. */
  value: number;
  className?: string;
} & VariantProps<typeof fillVariants>) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span
      data-slot="progress-bar"
      aria-hidden="true"
      className={cn(
        "block h-2 w-full overflow-hidden rounded-full bg-meter-track in-data-[tone=ink]:bg-ink-foreground/15",
        className,
      )}
    >
      <span
        className={fillVariants({ tone })}
        // eslint-disable-next-line fitness/no-inline-style -- The fill's width is the fraction, known only at runtime.
        style={{ width: `${percent}%` }}
      />
    </span>
  );
}
