import type { ReactNode } from 'react';
import { Field as FormField, FieldLabel, FieldDescription } from '../components/ui/field.js';

export function Field({
  label,
  id,
  children,
  hint,
}: {
  label: string;
  id: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <FormField>
      <FieldLabel htmlFor={id} className="text-[13px] font-medium text-foreground">
        {label}
      </FieldLabel>
      {children}
      {hint ? <FieldDescription className="text-xs leading-5">{hint}</FieldDescription> : null}
    </FormField>
  );
}

export function Step({
  number,
  title,
  children,
}: {
  number: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex gap-3.5">
      <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border border-border bg-secondary text-xs font-semibold tabular-nums text-foreground">
        {number}
      </span>
      <div className="grid min-w-0 flex-1 gap-2.5 text-[13px] text-muted-foreground [&>p]:leading-6">
        <h3 className="font-medium text-foreground">{title}</h3>
        {children}
      </div>
    </div>
  );
}
