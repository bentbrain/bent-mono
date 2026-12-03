import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import { Text as RNText, TextInput as RNTextInput } from "react-native";
import type { TextInputInstance, TextInputProps, TextProps } from "react-native";
import type { Ref } from "react";
import { numberPad } from "./numberPad";
import { cn } from "./utils";

/**
 * Text roles follow the type scale in apps/fitness/docs/design.md:
 * `largeTitle` is the page title, `title` a section title, `headline` a
 * card title, `body` body text, `label` meta text and `caption` an eyebrow.
 * `display` is for large numbers such as timers and totals.
 */
const textVariants = cva("", {
  variants: {
    textRole: {
      micro: "text-3xs",
      caption: "text-2xs",
      label: "text-xs",
      footnote: "text-sm",
      body: "text-base",
      headline: "text-lg",
      title: "text-xl tracking-tight",
      largeTitle: "text-2xl tracking-tight",
      display: "text-3xl tracking-tight",
    },
    weight: {
      regular: "font-normal",
      medium: "font-medium",
      semibold: "font-semibold",
      bold: "font-bold",
      heavy: "font-extrabold",
    },
    tone: {
      default: "text-foreground",
      secondary: "text-foreground-secondary",
      muted: "text-foreground-muted",
      primary: "text-primary",
      done: "text-done-foreground",
      onDone: "text-on-done",
      missed: "text-missed-foreground",
      danger: "text-danger-foreground",
      inverse: "text-primary-foreground",
      onVolt: "text-volt-foreground",
      volt: "text-volt",
      ink: "text-ink-foreground",
      inkMuted: "text-ink-muted",
    },
  },
  defaultVariants: { textRole: "body", weight: "regular", tone: "default" },
});

export type TextTone = NonNullable<VariantProps<typeof textVariants>["tone"]>;

export type AppTextProps = TextProps &
  VariantProps<typeof textVariants> & {
    className?: string;
    /** Digits of equal width, for numbers that change in place. */
    numeric?: boolean;
  };

/** Text in one of the app's roles, coloured by a semantic tone. */
export function AppText({ className, textRole, weight, tone, numeric, ...props }: AppTextProps) {
  return (
    <RNText
      data-slot="text"
      className={cn(textVariants({ textRole, weight, tone }), numeric && "tabular-nums", className)}
      {...props}
    />
  );
}

/** A short uppercase label above a group, such as a list section's title. */
export function Eyebrow({ className, tone = "muted", ...props }: Omit<AppTextProps, "textRole" | "weight">) {
  return (
    <AppText
      textRole="caption"
      weight="bold"
      tone={tone}
      className={cn("tracking-widest uppercase", className)}
      {...props}
    />
  );
}

export type AppTextInputProps = Omit<TextInputProps, "placeholderTextColor"> & {
  className?: string;
  ref?: Ref<TextInputInstance>;
  /** Digits of equal width, for number fields. */
  numeric?: boolean;
};

const numberPads = new Set(["number-pad", "decimal-pad", "numeric"]);

/**
 * A single text field in the app's input style. A field with a number pad
 * shows the Done bar above the keyboard while it has focus.
 */
export function AppTextInput({ className, ref, onFocus, onBlur, numeric, ...props }: AppTextInputProps) {
  const pad =
    numberPads.has(props.keyboardType ?? "") || props.inputMode === "decimal" || props.inputMode === "numeric";
  return (
    <RNTextInput
      ref={ref}
      data-slot="input"
      onFocus={(event) => {
        if (pad) numberPad.focus();
        onFocus?.(event);
      }}
      onBlur={(event) => {
        if (pad) numberPad.blur();
        onBlur?.(event);
      }}
      className={cn(
        "min-h-12 rounded-control border border-input-border bg-input px-3.5 py-3 text-base text-foreground border-continuous",
        numeric && "tabular-nums",
        className,
      )}
      placeholderTextColorClassName="accent-placeholder"
      selectionColorClassName="accent-primary"
      cursorColorClassName="accent-primary"
      {...props}
    />
  );
}
