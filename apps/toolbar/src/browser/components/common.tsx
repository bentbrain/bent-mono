import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy, MessageCircle, Bot, Send, Target, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button.js';
import { Avatar, AvatarFallback } from './ui/avatar.js';
import { Badge } from './ui/badge.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.js';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from './ui/select.js';
import { Field, FieldLabel } from './ui/field.js';
import { Label } from './ui/label.js';
import {
  Empty as EmptyState,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from './ui/empty.js';
import { Textarea } from './ui/textarea.js';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip.js';
import { cn } from '../lib/utils.js';
import { initials, relativeTime } from '../ui.js';
import type { Thread } from '../../shared/models.js';
import { publicJobSchema } from '../../shared/models.js';
import { z } from 'zod';
import { MessageReactions } from './message-reactions.js';

export type Work = z.infer<typeof publicJobSchema>;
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
export function JobBadge({ job }: { job: Work }) {
  const delivery = job.delivery?.details;
  const label =
    delivery?.stage === 'verified'
      ? 'Verified in production'
      : job.attention === 'unclaimed'
        ? 'Waiting for runner'
        : job.attention === 'remaining'
          ? 'Work remaining'
          : job.status === 'failed'
            ? 'Run interrupted'
            : job.status === 'review'
              ? 'Ready for review'
              : job.status;
  return (
    <Badge
      variant="secondary"
      className={cn(
        'h-5 border-0 px-2 text-[11px] font-medium capitalize',
        delivery?.stage === 'verified'
          ? 'bg-emerald-500/12 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300'
          : job.attention
            ? 'bg-amber-500/12 text-amber-900 dark:bg-amber-500/15 dark:text-amber-300'
            : job.status === 'review'
              ? 'bg-blue-500/12 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300'
              : '',
      )}
    >
      {label}
    </Badge>
  );
}
function DeliveryDetails({ job }: { job: Work }) {
  const delivery = job.delivery?.details;
  if (!delivery)
    return job.status === 'review' ? (
      <p className="text-xs text-muted-foreground">Production delivery has not been recorded.</p>
    ) : null;
  const links = [
    { label: 'Run', url: delivery.runUrl },
    { label: 'Pull request', url: delivery.pullRequestUrl },
    { label: 'Review', url: delivery.reviewUrl },
    { label: 'Deployment', url: delivery.deploymentUrl },
    { label: 'Verification', url: delivery.verificationUrl },
  ];
  return (
    <section
      aria-label="Delivery"
      className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs leading-5"
    >
      <p className="font-medium text-foreground">
        {delivery.stage === 'verified' ? 'Verified in production' : `Delivery: ${delivery.stage}`}
      </p>
      <p data-feedback-content>{delivery.summary}</p>
      {delivery.remaining.length ? (
        <div role="status">
          <p className="font-medium text-foreground">
            {job.status === 'cancelled' ? 'Cancelled requirements' : 'Remaining work'}
          </p>
          <ul className="list-disc space-y-1 pl-4">
            {delivery.remaining.map((item, index) => (
              <li data-feedback-content key={index}>
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {links.map((link) =>
          link.url ? (
            <a
              key={link.label}
              className="font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-3 hover:decoration-foreground"
              href={link.url}
              target="_blank"
              rel="noreferrer"
            >
              {link.label}
            </a>
          ) : null,
        )}
      </div>
      {delivery.commit ? (
        <p className="break-all font-mono text-[11px] text-muted-foreground">
          Commit {delivery.commit}
        </p>
      ) : null}
      {job.recovery ? (
        <p data-feedback-content>Resumed after inspection: {job.recovery.inspection}</p>
      ) : null}
    </section>
  );
}
export function UnsubmittedFeedback({ thread, job }: { thread: Thread; job?: Work | undefined }) {
  if (!thread.unsubmittedMessageCount) return null;
  return (
    <Badge
      variant="secondary"
      className="h-5 border-0 bg-amber-500/12 px-2 text-[11px] font-medium text-amber-900 dark:bg-amber-500/15 dark:text-amber-300"
    >
      {job ? 'New feedback not sent to agent' : 'Not sent to agent'}
    </Badge>
  );
}
export function Conversation({
  thread,
  job,
  role,
  onReply,
  onReact,
  onSend,
  onResolve,
  onHighlight,
  onCancel,
  compact = false,
  actorId,
}: {
  actorId?: string | undefined;
  thread: Thread;
  job?: Work | undefined;
  role: string;
  onReply: (body: string) => Promise<void>;
  onReact: (messageId: string, emoji: string) => Promise<void>;
  onSend: () => Promise<void>;
  onResolve: () => Promise<void>;
  onHighlight?: (() => void) | undefined;
  onCancel?: (() => Promise<void>) | undefined;
  compact?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState('');
  const locked = useRef(false);
  const actionError = useRef<string | number | null>(null);
  const busy = Boolean(pending);
  const unsubmitted = Boolean(thread.unsubmittedMessageCount);
  const activeWork = !!job && ['queued', 'running'].includes(job.status);
  const work = async (label: string, action: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    if (actionError.current !== null) toast.dismiss(actionError.current);
    actionError.current = null;
    setPending(label);
    try {
      await action();
    } catch (error) {
      actionError.current = toast.error(
        error instanceof Error ? error.message : 'Could not complete this action.',
      );
    } finally {
      locked.current = false;
      setPending('');
    }
  };
  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
        compact && 'text-xs',
      )}
    >
      <div className="min-h-24 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="mb-4 rounded-lg border border-border bg-muted/40 p-3">
          <code className="block break-all font-mono text-[11px] font-medium text-foreground">
            {thread.context.anchor.selector}
          </code>
          <p
            data-feedback-content
            className="mt-1.5 line-clamp-2 text-xs leading-5 text-muted-foreground"
          >
            {thread.context.anchor.text || thread.context.anchor.tag}
          </p>
          {onHighlight ? (
            <Button
              variant="ghost"
              size="xs"
              className="mt-2 -ml-1.5 text-muted-foreground hover:text-foreground"
              onClick={onHighlight}
            >
              <Target className="size-3" /> Show element
            </Button>
          ) : (
            <p className="mt-1.5 break-all font-mono text-[11px] text-muted-foreground">
              {thread.context.url} · {thread.context.viewport.width} ×{' '}
              {thread.context.viewport.height}
            </p>
          )}
        </div>
        {thread.messages.map((message) => (
          <div key={message.id} className="mb-4 flex gap-2.5 last:mb-0">
            <Person name={message.author} agent={message.kind === 'agent'} small />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <strong
                  data-feedback-content
                  className="min-w-0 max-w-full break-words font-medium text-foreground"
                >
                  {message.author}
                </strong>
                {message.kind === 'agent' ? (
                  <Badge variant="secondary" className="h-4.5 px-1.5 text-[10px]">
                    Agent
                  </Badge>
                ) : null}
                <time className="text-[11px] text-muted-foreground">
                  {relativeTime(message.createdAt)}
                </time>
              </div>
              <p
                data-feedback-content
                className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground"
              >
                {message.body}
              </p>
              <MessageReactions
                message={message}
                actorId={actorId}
                disabled={busy || role === 'viewer'}
                onReact={(emoji) => work('react', () => onReact(message.id, emoji))}
              />
            </div>
          </div>
        ))}
        {job ? (
          <div className="mt-4 space-y-2">
            <JobBadge job={job} />
            <DeliveryDetails job={job} />
            {job.status === 'review' &&
            job.result &&
            !thread.messages.some(
              (message) => message.id === job.id && message.body === job.result,
            ) ? (
              <p
                data-feedback-content
                className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground"
              >
                {job.result}
              </p>
            ) : null}
            <p className="text-xs leading-5 text-muted-foreground">
              {job.delivery?.details.stage === 'verified'
                ? 'Production verification is recorded for this request.'
                : job.status === 'queued'
                  ? job.attention === 'unclaimed'
                    ? 'This request has waited more than 10 minutes. No runner has claimed it.'
                    : 'Queued. Waiting for the agent.'
                  : job.status === 'running'
                    ? (job.leaseExpiresAt ?? 0) < Date.now()
                      ? 'The runner lost connection. Check its local run record before cancelling or requesting a retry.'
                      : 'Agent running.'
                    : job.status === 'review'
                      ? unsubmitted
                        ? 'The submitted request is ready for review. Newer feedback has not been sent.'
                        : 'Review the proposed change before resolving this thread.'
                      : job.status === 'failed' && job.result
                        ? job.result
                        : `Work ${job.status}.`}
            </p>
          </div>
        ) : null}
      </div>
      {unsubmitted ? (
        <div
          role="status"
          className="shrink-0 space-y-1.5 border-t border-border bg-muted/30 px-4 py-3 sm:px-5"
        >
          <UnsubmittedFeedback thread={thread} job={job} />
          <p className="text-xs leading-5 text-muted-foreground">
            {activeWork
              ? 'This feedback is outside the current request. Send it after the current work finishes.'
              : role === 'owner'
                ? 'Send the remaining feedback to request another agent run.'
                : 'A project owner must send this feedback to request an agent run.'}
          </p>
        </div>
      ) : null}
      {role !== 'viewer' ? (
        <form
          className="grid shrink-0 gap-3 border-t border-border bg-card px-4 py-3.5 sm:px-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim())
              void work('reply', async () => {
                await onReply(draft);
                setDraft('');
              });
          }}
        >
          <Label htmlFor={`reply-${thread.id}`} className="sr-only">
            Reply
          </Label>
          <Textarea
            id={`reply-${thread.id}`}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            placeholder="Reply…"
            className="max-h-32 min-h-16 resize-none overflow-y-auto text-[13px]"
            maxLength={8000}
            required
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {role === 'owner' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy || activeWork}
                  onClick={() => void work('send', onSend)}
                >
                  {pending === 'send' ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Bot className="size-3" />
                  )}
                  {pending === 'send'
                    ? 'Sending to agent…'
                    : job && unsubmitted
                      ? 'Send remaining feedback'
                      : 'Send to agent'}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void work('resolve', onResolve)}
              >
                <Check className="size-3" />
                {pending === 'resolve'
                  ? 'Saving…'
                  : thread.status === 'open'
                    ? 'Resolve'
                    : 'Reopen'}
              </Button>
              {role === 'owner' &&
              onCancel &&
              job &&
              (['queued', 'running'].includes(job.status) ||
                Boolean(job.delivery?.details.remaining.length)) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void work('cancel', onCancel)}
                >
                  {pending === 'cancel' ? 'Cancelling…' : 'Cancel work'}
                </Button>
              ) : null}
            </div>
            <Button size="sm" type="submit" disabled={busy || !draft.trim()}>
              {pending === 'reply' ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Send className="size-3" />
              )}
              {pending === 'reply' ? 'Replying…' : 'Reply'}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
