"use client";

import { Button as SdkButton, type ButtonState } from "@ui-sdk/react/button";
import { Toggle as SdkToggle, type ToggleState } from "@ui-sdk/react/toggle";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../utils";

/**
 * Button appearances in shadcn style. The app's stylesheet defines the
 * colour tokens (primary, card, accent, ring). Use these classes on other
 * UI SDK parts that look like buttons, such as a dialog's close part or a
 * link, so every button-shaped control matches.
 */
export const buttonVariants = cva(
  "bent-button inline-flex shrink-0 items-center justify-center gap-2 max-w-full rounded-full border text-center font-semibold wrap-anywhere no-underline transition-colors select-none disabled:cursor-default disabled:opacity-45 data-disabled:cursor-default data-disabled:opacity-45 [&_svg]:shrink-0",
  {
    variants: {
      appearance: {
        primary:
          "bent-button--primary border-transparent bg-primary text-primary-foreground shadow-[inset_0_0_0_1px_rgb(20_22_18/0.14)] hover:bg-primary-hover dark:shadow-none",
        outline:
          "bent-button--outline border-border-strong bg-card text-foreground hover:bg-muted",
        ghost:
          "bent-button--ghost border-transparent bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground",
        ink: "bent-button--ink border-transparent bg-ink text-ink-foreground hover:bg-ink-hover",
      },
      size: {
        default: "min-h-11 px-[18px] py-2.5 text-[0.9375rem] leading-tight",
        sm: "min-h-9 px-3.5 py-1.5 text-meta",
        icon: "size-11 p-0",
      },
    },
    defaultVariants: { size: "default" },
  },
);

type Appearance = NonNullable<
  VariantProps<typeof buttonVariants>["appearance"]
>;
type Size = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

function classes<State>(
  appearance: Appearance | undefined,
  size: Size | undefined,
  className: string | ((state: State) => string | undefined) | undefined,
) {
  // A button without an appearance takes only its own classes, as a
  // navigation link or a custom control does.
  const base = appearance ? buttonVariants({ appearance, size }) : undefined;
  return typeof className === "function"
    ? (state: State) => cn(base, className(state)) || undefined
    : cn(base, className) || undefined;
}

export type ButtonProps = ComponentProps<typeof SdkButton> & {
  appearance?: Appearance;
  size?: Size;
};

/**
 * A UI SDK button with the shared bent.build appearances. Agents reach it
 * through the UI SDK agent bridge, by its accessible name.
 */
export function Button({ appearance, size, className, ...props }: ButtonProps) {
  return (
    <SdkButton
      {...props}
      className={classes<ButtonState>(appearance, size, className)}
    />
  );
}

export type ToggleProps = ComponentProps<typeof SdkToggle> & {
  appearance?: Appearance;
  size?: Size;
};

/** A UI SDK toggle button with the shared appearances; it reports aria-pressed. */
export function Toggle({ appearance, size, className, ...props }: ToggleProps) {
  return (
    <SdkToggle
      {...props}
      className={classes<ToggleState>(appearance, size, className)}
    />
  );
}
