"use client";

import {
  MeterIndicator,
  MeterTrack,
  Meter as SdkMeter,
} from "@ui-sdk/react/meter";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../utils";

/** The fill's colour: volt while in progress, or a status colour. */
const indicatorVariants = cva("bent-meter-indicator h-full rounded-full", {
  variants: {
    tone: {
      default: "bg-(--bent-meter-fill,var(--meter-fill))",
      done: "bg-done",
      missed: "bg-missed",
    },
  },
  defaultVariants: { tone: "default" },
});

export type MeterProps = Omit<
  ComponentProps<typeof SdkMeter>,
  "children" | "className"
> & { className?: string } & VariantProps<typeof indicatorVariants>;

/**
 * A bar that fills to show a value within a known range, such as calories
 * toward a daily target. Screen readers and agents read the same value. Name
 * it with `aria-label`, and say what the value means with `getValueLabel`.
 * Volt fills an ink track; `tone` sets a done or missed fill, and
 * `--bent-meter-fill`, `--bent-meter-track` and `--bent-meter-height` change
 * the defaults.
 */
export function Meter({ className, tone, ...props }: MeterProps) {
  return (
    <SdkMeter {...props} className={cn("bent-meter", className)}>
      <MeterTrack className="bent-meter-track h-(--bent-meter-height,8px) overflow-hidden rounded-full bg-(--bent-meter-track,var(--meter-track))">
        <MeterIndicator className={indicatorVariants({ tone })} />
      </MeterTrack>
    </SdkMeter>
  );
}
