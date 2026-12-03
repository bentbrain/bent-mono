"use client";

import {
  MeterIndicator,
  MeterTrack,
  Meter as SdkMeter,
} from "@ui-sdk/react/meter";
import type { ComponentProps } from "react";
import { cn } from "../utils";

export type MeterProps = Omit<
  ComponentProps<typeof SdkMeter>,
  "children" | "className"
> & { className?: string };

/**
 * A bar that fills to show a value within a known range, such as calories
 * toward a daily target. Screen readers and agents read the same value. Name
 * it with `aria-label`, and say what the value means with `getValueLabel`.
 * Volt fills an ink track; `--bent-meter-fill`, `--bent-meter-track` and
 * `--bent-meter-height` change them.
 */
export function Meter({ className, ...props }: MeterProps) {
  return (
    <SdkMeter {...props} className={cn("bent-meter", className)}>
      <MeterTrack className="bent-meter-track h-(--bent-meter-height,8px) overflow-hidden rounded-full bg-(--bent-meter-track,var(--meter-track))">
        <MeterIndicator className="bent-meter-indicator h-full rounded-full bg-(--bent-meter-fill,var(--meter-fill))" />
      </MeterTrack>
    </SdkMeter>
  );
}
