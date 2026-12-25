import type { ReactNode } from 'react';
import { Copy, MessageCircle, Bot } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button.js';
import { Avatar, AvatarFallback } from './ui/avatar.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.js';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from './ui/select.js';
import { Field, FieldLabel } from './ui/field.js';
import {
  Empty as EmptyState,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from './ui/empty.js';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip.js';
import { cn } from '../lib/utils.js';
import { initials } from '../ui.js';

export function Brand({ small = false }: { small?: boolean }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', small ? 'gap-2.5' : 'gap-3')}>
      <span
        className={cn(
          'grid size-9 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground shadow-xs',
          small && 'size-8 rounded-lg',
        )}
      >
        <MessageCircle className={cn('size-4', !small && 'size-[18px]')} />
      </span>
      <span className="min-w-0">
        <span
          className={cn(
            'block truncate font-semibold tracking-tight text-foreground',
            small ? 'text-sm leading-tight' : 'text-lg leading-tight',
          )}
        >
          Feedback
        </span>
        <span
          className={cn(
            'block truncate text-muted-foreground',
            small ? 'text-[11px] leading-tight' : 'text-xs leading-tight',
          )}
        >
          toolbar.bent.build
        </span>
      </span>
    </div>
  );
}
export function Person({
  name,
  agent = false,
  small = false,
}: {
  name: string;
  agent?: boolean;
  small?: boolean;
}) {
  return (
    <Avatar className={cn('size-8 border border-border', small && 'size-7')}>
      <AvatarFallback
        className={cn(
          'bg-secondary text-[11px] font-medium text-secondary-foreground',
          agent && 'rounded-lg bg-primary/10 text-foreground',
        )}
      >
        {agent ? <Bot className="size-3.5" /> : initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
export function PageHeading({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-[26px]">
          {title}
        </h1>
        {description ? (
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}
export function Section({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn('min-w-0 gap-0 rounded-xl py-0 shadow-2xs', className)}>
      <CardHeader className="border-b border-border px-6 py-4">
        <CardTitle className="text-[15px] font-semibold tracking-tight">{title}</CardTitle>
        {description ? (
          <CardDescription className="text-[13px]">{description}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="p-6">{children}</CardContent>
    </Card>
  );
}
export function Empty({
  title,
  description,
  children,
  symbol,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  symbol?: ReactNode;
}) {
  return (
    <EmptyState className="gap-3 px-5 py-12">
      <EmptyHeader className="gap-3">
        <EmptyMedia
          variant="icon"
          className="mb-1 size-11 rounded-xl border border-border bg-muted/60 text-foreground shadow-2xs"
        >
          {symbol ?? <MessageCircle className="size-5" />}
        </EmptyMedia>
        <EmptyTitle className="text-sm font-semibold">{title}</EmptyTitle>
        {description ? (
          <EmptyDescription className="max-w-xs text-[13px] leading-relaxed">
            {description}
          </EmptyDescription>
        ) : null}
      </EmptyHeader>
      {children ? <EmptyContent>{children}</EmptyContent> : null}
    </EmptyState>
  );
}
export function Code({ children, copy = true }: { children: string; copy?: boolean }) {
  return (
    <div className="relative">
      <pre
        className={cn(
          'overflow-x-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-border bg-muted/50 p-3.5 font-mono text-xs leading-6 text-foreground',
          copy && 'pr-11',
        )}
      >
        {children}
      </pre>
      {copy ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
          aria-label="Copy code"
          onClick={() =>
            void navigator.clipboard.writeText(children).then(
              () => toast.success('Copied to clipboard.'),
              () => toast.error('Could not access your clipboard.'),
            )
          }
        >
          <Copy className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
export function Choice({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Field>
      <FieldLabel className="text-xs font-medium text-foreground">{label}</FieldLabel>
      <Select
        value={value}
        onValueChange={(next) => {
          if (typeof next === 'string') onChange(next);
        }}
        items={options}
        disabled={disabled}
      >
        <SelectTrigger
          className="h-9 w-full min-w-0 max-w-full bg-card text-[13px]"
          aria-label={label}
        >
          <SelectValue data-feedback-content />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {options.map((item) => (
            <SelectItem key={item.value} value={item.value} data-feedback-content>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
export function IconAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:text-foreground"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
