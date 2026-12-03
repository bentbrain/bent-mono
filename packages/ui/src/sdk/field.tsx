"use client";

import type { ComponentProps, ReactNode } from "react";
import {
  Checkbox as SdkCheckbox,
  CheckboxIndicator,
} from "@ui-sdk/react/checkbox";
import {
  Field as SdkField,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@ui-sdk/react/field";
import { Input as SdkInput } from "@ui-sdk/react/input";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Textarea as SdkTextarea } from "@ui-sdk/react/textarea";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
  Select as SdkSelect,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { cn } from "../utils";

export { FieldDescription, FieldError, FieldLabel };

/**
 * The look of a text control, in shadcn style. Use it on other UI SDK parts
 * that open a list or a picker, so they match the fields beside them.
 */
export const controlClass =
  "bent-control flex w-full min-w-0 min-h-11 rounded-md border border-input bg-card px-3 py-2 text-base font-normal text-foreground transition-colors placeholder:text-muted-foreground focus-visible:border-ring disabled:cursor-default disabled:opacity-45 data-disabled:cursor-default data-disabled:opacity-45 aria-invalid:border-destructive";

/** A popup list's panel and its items. */
export const selectContentClass =
  "bent-select-content z-50 max-h-[min(320px,var(--available-height))] min-w-(--anchor-width) overflow-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lift";
export const selectItemClass =
  "bent-select-item cursor-pointer rounded-sm px-3 py-2.5 data-disabled:cursor-default data-disabled:opacity-45 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-selected:font-semibold";

/** A control that opens a list, with its chevron. */
export const selectTriggerClass = cn(
  controlClass,
  "bent-select-trigger items-center justify-between gap-2 text-start after:size-2 after:flex-none after:-translate-y-0.5 after:rotate-45 after:border-r-2 after:border-b-2 after:border-current after:content-[''] [&_[data-placeholder]]:text-muted-foreground",
);

export type Choice = { value: string; label: string; disabled?: boolean };

/** A UI SDK field: its label names the control inside it, for people and agents. */
export function Field({
  className,
  ...props
}: ComponentProps<typeof SdkField> & { className?: string }) {
  return (
    <SdkField
      {...props}
      className={cn(
        "bent-field grid min-w-0 gap-1.5 [&>label]:text-meta [&>label]:font-semibold [&>label]:text-secondary-foreground",
        className,
      )}
    />
  );
}

export function Input({
  className,
  ...props
}: ComponentProps<typeof SdkInput> & { className?: string }) {
  return <SdkInput {...props} className={cn(controlClass, className)} />;
}

export function Textarea({
  className,
  ...props
}: ComponentProps<typeof SdkTextarea> & { className?: string }) {
  return (
    <SdkTextarea
      {...props}
      className={cn(controlClass, "min-h-24 resize-y", className)}
    />
  );
}

/** A list of choices in a popup, with the shared control look. */
export function Select({
  items,
  value,
  onValueChange,
  placeholder,
  name,
  disabled,
  required,
  className,
  contentProps,
}: {
  items: Choice[];
  /** Props for the popup list, like privacy attributes for page capture tools. */
  contentProps?: Omit<
    ComponentProps<typeof SelectContent>,
    "children" | "className"
  > & { [attribute: `data-${string}`]: string | boolean | undefined };
  value?: string | null;
  onValueChange?: (value: string | null) => void;
  placeholder?: string;
  name?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
}) {
  return (
    <SdkSelect
      value={value}
      onValueChange={(next, details) => {
        // An agent can ask for a list, which a single choice refuses.
        if (next !== null && typeof next !== "string") details.cancel();
        else onValueChange?.(next);
      }}
      placeholder={placeholder}
      name={name}
      disabled={disabled}
      required={required}
    >
      <SelectTrigger className={cn(selectTriggerClass, className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        {...contentProps}
        className={selectContentClass}
      >
        {items.map((item) => (
          <SelectItem
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className={selectItemClass}
          >
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </SdkSelect>
  );
}

/** A compact row of choices, all visible. */
export function Segments({
  items,
  value,
  onValueChange,
  name,
  disabled,
  className,
}: {
  items: Choice[];
  value?: string | null;
  onValueChange?: (value: string | null) => void;
  name?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <SegmentedControl
      value={value}
      onValueChange={(next) => onValueChange?.(next)}
      name={name}
      disabled={disabled}
      className={cn(
        "bent-segments flex max-w-[420px] flex-wrap gap-1 rounded-full bg-secondary p-1",
        className,
      )}
    >
      {items.map((item) => (
        <SegmentedControlItem
          key={item.value}
          value={item.value}
          disabled={item.disabled}
          className={
            "bent-segment min-h-10 flex-1 basis-0 cursor-pointer rounded-full px-3 py-2 text-[0.9375rem] font-semibold text-secondary-foreground transition-colors hover:text-foreground data-checked:bg-primary data-checked:text-primary-foreground data-checked:shadow-[inset_0_0_0_1.5px_var(--primary-border)] data-disabled:cursor-default data-disabled:opacity-45 dark:data-checked:shadow-none"
          }
        >
          {item.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

/**
 * One choice from a short list, each option a radio with its label beside
 * it. Name the group with `aria-labelledby`, such as a legend's id.
 */
export function Radios({
  items,
  value,
  onValueChange,
  name,
  disabled,
  className,
  ...labels
}: {
  items: Choice[];
  value?: string | null;
  onValueChange?: (value: string) => void;
  name?: string;
  disabled?: boolean;
  className?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}) {
  return (
    <RadioGroup
      value={value ?? null}
      onValueChange={(next, details) => {
        // A choice once made stays made; an agent can't clear it.
        if (next === null) details.cancel();
        else onValueChange?.(next);
      }}
      name={name}
      disabled={disabled}
      className={cn("bent-radios grid gap-1", className)}
      {...labels}
    >
      {items.map((item) => (
        <label
          key={item.value}
          className="bent-radio-option flex min-h-11 cursor-pointer items-center gap-2.5"
        >
          <Radio
            value={item.value}
            disabled={item.disabled}
            className={
              "bent-radio inline-grid size-5 flex-none cursor-pointer place-items-center rounded-full border-2 border-input bg-card data-checked:border-foreground data-disabled:cursor-default data-disabled:opacity-45 dark:data-checked:border-primary"
            }
          >
            <RadioIndicator className="bent-radio-indicator size-2.5 rounded-full bg-foreground dark:bg-primary" />
          </Radio>
          {item.label}
        </label>
      ))}
    </RadioGroup>
  );
}

/** A checkbox whose field label sits beside it. */
type CheckedDetails = Parameters<
  NonNullable<ComponentProps<typeof SdkCheckbox>["onCheckedChange"]>
>[1];

export function Checkbox({
  label,
  checked,
  onCheckedChange,
  name,
  disabled,
  className,
}: {
  label: ReactNode;
  checked?: boolean;
  /** `details.source` says whether a person or an agent changed it. */
  onCheckedChange?: (checked: boolean, details: CheckedDetails) => void;
  name?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <SdkField
      className={cn("bent-check flex min-h-11 items-center gap-2", className)}
    >
      <SdkCheckbox
        checked={checked}
        onCheckedChange={(next, details) => {
          // A two-state box refuses "indeterminate" instead of unchecking.
          if (typeof next !== "boolean") details.cancel();
          else onCheckedChange?.(next, details);
        }}
        name={name}
        value="on"
        disabled={disabled}
        className={
          "bent-checkbox inline-grid size-5 flex-none cursor-pointer place-items-center rounded-[5px] border-2 border-input bg-card text-primary-foreground data-checked:border-primary-border data-checked:bg-primary data-disabled:cursor-default data-disabled:opacity-45"
        }
      >
        <CheckboxIndicator className="bent-checkbox-indicator h-[11px] w-1.5 -translate-y-px rotate-45 border-r-2 border-b-2 border-current" />
      </SdkCheckbox>
      <FieldLabel>{label}</FieldLabel>
    </SdkField>
  );
}
