import { useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Bot, Check, Loader2, RotateCcw, Target } from 'lucide-react';
import { toast } from 'sonner';
import type { Thread } from '../../shared/models.js';
import {
  agentStatus,
  canSend,
  firstUnsentMessage,
  isLoaded,
  replyThenSend,
  messageIds,
} from '../agent-status.js';
import { postDraft, useDraft, type Drafts } from '../drafts.js';
import type { Work } from '../agent-status.js';
import { cn } from '../lib/utils.js';
import { messageOf, relativeTime } from '../ui.js';
import { Person } from './common.js';
import { MessageReactions } from './message-reactions.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Label } from './ui/label.js';
import { Textarea } from './ui/textarea.js';

const tones = {
  neutral: '',
  working: 'bg-blue-500/12 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300',
  attention: 'bg-amber-500/12 text-amber-900 dark:bg-amber-500/15 dark:text-amber-300',
  review: 'bg-violet-500/12 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300',
  verified: 'bg-emerald-500/12 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
};

export function AgentBadge({ job }: { job: Work }) {
  const status = agentStatus(job);
  return (
    <Badge
      variant="secondary"
      className={cn('h-5 border-0 px-2 text-[11px] font-medium', tones[status.tone])}
    >
      {status.tone === 'working' ? <Loader2 className="size-3 animate-spin" /> : null}
      {status.label}
    </Badge>
  );
}

const comments = (count: number) => `${count} new ${count === 1 ? 'comment' : 'comments'}`;

// Quiet text for lists. The badge already carries the request's own state.
export function UnsentNote({ thread, job }: { thread: Thread; job?: Work | undefined }) {
  const count = thread.unsubmittedMessageCount;
  if (!count) return null;
  return <span>{job ? `${comments(count)} not sent` : 'Not sent to agent'}</span>;
}

export function ElementSummary({ anchor }: { anchor: Thread['context']['anchor'] }) {
  return (
    <span className="flex min-w-0 items-center gap-2" title={anchor.selector}>
      <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
        {anchor.tag}
      </code>
      <span data-feedback-content className="truncate text-xs text-muted-foreground">
        {anchor.text || anchor.label || anchor.selector}
      </span>
    </span>
  );
}

// Keep the text field and its actions in one box, so a click anywhere in it starts typing.
export function ComposerBox({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-input bg-background transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40">
      {children}
    </div>
  );
}
export const composerField =
  'max-h-32 resize-none overflow-y-auto border-0 bg-transparent px-3 pt-2.5 pb-1 text-[13px] leading-5 focus-visible:ring-0 dark:bg-transparent';

// Command or Control with Enter submits. Enter alone still adds a line.
export function submitOnShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing)
    return;
  event.preventDefault();
  event.currentTarget.form?.requestSubmit();
}

function DeliveryDetails({ job }: { job: Work }) {
  const delivery = job.delivery?.details;
  if (!delivery) return null;
  const links = [
    { label: 'Run', url: delivery.runUrl },
    { label: 'Pull request', url: delivery.pullRequestUrl },
    { label: 'Review', url: delivery.reviewUrl },
    { label: 'Deployment', url: delivery.deploymentUrl },
    { label: 'Verification', url: delivery.verificationUrl },
  ].filter((link) => link.url);
  return (
    <section
      aria-label="Delivery"
      className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs leading-5"
    >
      <p data-feedback-content className="text-foreground">
        {delivery.summary}
      </p>
      {delivery.remaining.length ? (
        <div>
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
      {links.length ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {links.map((link) => (
            <a
              key={link.label}
              className="font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-3 hover:decoration-foreground"
              href={link.url}
              target="_blank"
              rel="noreferrer"
            >
              {link.label}
            </a>
          ))}
        </div>
      ) : null}
      {delivery.commit ? (
        <p className="break-all font-mono text-[11px] text-muted-foreground">
          Commit {delivery.commit}
        </p>
      ) : null}
      {job.recovery ? (
        <p data-feedback-content className="text-muted-foreground">
          Resumed after inspection: {job.recovery.inspection}
        </p>
      ) : null}
    </section>
  );
}

function Message({
  message,
  children,
}: {
  message: Thread['messages'][number];
  children: ReactNode;
}) {
  return (
    <div className="group/message relative flex gap-2.5">
      <Person name={message.author} agent={message.kind === 'agent'} small />
      <div className="min-w-0 flex-1">
        <div className="flex min-h-7 flex-wrap items-center gap-x-2 pr-10 text-xs">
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
          <time
            dateTime={message.createdAt}
            title={new Date(message.createdAt).toLocaleString()}
            className="text-[11px] text-muted-foreground"
          >
            {relativeTime(message.createdAt)}
          </time>
        </div>
        <p
          data-feedback-content
          className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground"
        >
          {message.body}
        </p>
        {children}
      </div>
    </div>
  );
}

export function Conversation({
  thread,
  jobs,
  role,
  actorId,
  drafts,
  onReply,
  onReact,
  onSend,
  onResolve,
  onHighlight,
  onCancel,
}: {
  thread: Thread;
  // This thread's requests, oldest first.
  jobs: Work[];
  role: string;
  actorId?: string | undefined;
  // Unsent text by thread, kept while the panel is closed or another thread is open.
  drafts: Drafts;
  onReply: (body: string) => Promise<Thread | null>;
  onReact: (messageId: string, emoji: string) => Promise<void>;
  onSend: (thread: Thread) => Promise<void>;
  onResolve: () => Promise<void>;
  onHighlight?: (() => void) | undefined;
  onCancel: (job: Work) => Promise<void>;
}) {
  // Drafts belong to the person who wrote them.
  const draftKey = `${actorId ?? ''}:${thread.id}`;
  const { text: draft, seen, pending } = useDraft(drafts, draftKey);
  const loaded = isLoaded(thread);
  const setDraft = (text: string) => {
    drafts.update(draftKey, draft ? { text } : { text, seen: loaded ? messageIds(thread) : null });
  };
  // Someone can start typing before the replies load. They have read what loads first.
  useEffect(() => {
    if (draft && !seen && loaded) drafts.update(draftKey, { seen: messageIds(thread) });
  }, [draft, seen, loaded, drafts, draftKey, thread]);
  const actionError = useRef<string | number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const busy = Boolean(pending);
  const job = jobs.at(-1);
  const unsent = thread.unsubmittedMessageCount ?? 0;
  const jobIds = new Set(jobs.map(({ id }) => id));
  const firstUnsent = loaded ? firstUnsentMessage(thread, jobIds) : null;
  const status = job ? agentStatus(job) : null;
  const cancellable =
    job &&
    role === 'owner' &&
    (['queued', 'running'].includes(job.status) ||
      (job.status !== 'cancelled' && Boolean(job.delivery?.details.remaining.length)));

  // Open at the latest comment and follow new ones, unless the reader scrolled up.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [thread.messages.length, unsent, job?.id, job?.status, job?.delivery?.reportedAt]);

  const work = async (label: string, action: () => Promise<void>) => {
    if (drafts.get(draftKey).pending) return;
    if (actionError.current !== null) toast.dismiss(actionError.current);
    actionError.current = null;
    drafts.update(draftKey, { pending: label });
    try {
      await action();
    } catch (error) {
      actionError.current = toast.error(messageOf(error));
    } finally {
      drafts.update(draftKey, { pending: '' });
    }
  };
  const reply = () => {
    atEnd.current = true;
    return postDraft(drafts, draftKey, onReply);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1.5 sm:px-4">
        {onHighlight ? (
          <Button
            variant="ghost"
            size="sm"
            className="min-w-0 shrink justify-start gap-2 px-1.5 font-normal"
            aria-label="Show element"
            onClick={onHighlight}
          >
            <Target className="size-3.5 text-muted-foreground" />
            <ElementSummary anchor={thread.context.anchor} />
          </Button>
        ) : (
          <ElementSummary anchor={thread.context.anchor} />
        )}
        {role !== 'viewer' ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void work('resolve', onResolve)}
          >
            {thread.status === 'open' ? <Check /> : <RotateCcw />}
            {pending === 'resolve' ? 'Saving…' : thread.status === 'open' ? 'Resolve' : 'Reopen'}
          </Button>
        ) : null}
      </div>
      <div
        ref={scroller}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          atEnd.current = scrollHeight - scrollTop - clientHeight < 48;
        }}
        className="min-h-24 flex-1 space-y-4 overflow-y-auto px-4 py-4"
      >
        {thread.messages.map((message) => (
          <div key={message.id} className="space-y-4">
            {message.id === firstUnsent ? (
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                Not sent to agent
                <span className="h-px flex-1 bg-border" />
              </div>
            ) : null}
            <Message message={message}>
              <MessageReactions
                message={message}
                actorId={actorId}
                disabled={busy || role === 'viewer'}
                onReact={(emoji) => work('react', () => onReact(message.id, emoji))}
              />
            </Message>
          </div>
        ))}
        {loaded ? null : (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> Loading replies…
          </p>
        )}
        {/* A result that no longer fits in a full thread, or that no runner posted. */}
        {job?.result &&
        ['review', 'failed'].includes(job.status) &&
        !thread.messages.some((message) => message.id === job.id) ? (
          <p
            data-feedback-content
            className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground"
          >
            {job.result}
          </p>
        ) : null}
        {job ? <DeliveryDetails job={job} /> : null}
      </div>
      {job && status ? (
        <div
          role="status"
          className="grid shrink-0 gap-1 border-t border-border bg-muted/30 px-4 py-2.5 text-xs leading-5 text-muted-foreground"
        >
          <div className="flex min-h-6 items-center justify-between gap-2">
            <AgentBadge job={job} />
            {cancellable ? (
              <Button
                variant="ghost"
                size="xs"
                className="-mr-1.5"
                disabled={busy}
                onClick={() => void work('cancel', () => onCancel(job))}
              >
                {pending === 'cancel' ? 'Cancelling…' : 'Cancel work'}
              </Button>
            ) : null}
          </div>
          <p>
            <span>{status.detail}</span>{' '}
            {unsent ? (
              <span className="text-foreground">
                {comments(unsent)} not sent
                {job.status === 'running' ? '. Send when this run finishes.' : '.'}
              </span>
            ) : null}
          </p>
        </div>
      ) : null}
      {role !== 'viewer' ? (
        <form
          className="shrink-0 border-t border-border bg-card p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim())
              void work('reply', async () => {
                await reply();
              });
          }}
        >
          <ComposerBox>
            <Label htmlFor={`reply-${thread.id}`} className="sr-only">
              Reply
            </Label>
            <Textarea
              id={`reply-${thread.id}`}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              onKeyDown={submitOnShortcut}
              // This text is already on its way, so changing it could post part of it twice.
              readOnly={pending === 'reply' || pending === 'send'}
              placeholder="Reply…"
              className={cn(composerField, 'min-h-10')}
              maxLength={8000}
            />
            <div className="flex flex-wrap items-center justify-end gap-1.5 p-2 pt-1">
              <Button
                size="sm"
                type="submit"
                variant={role === 'owner' ? 'ghost' : 'default'}
                title="Command or Control + Enter"
                disabled={busy || !draft.trim()}
              >
                {pending === 'reply' ? <Loader2 className="animate-spin" /> : null}
                {pending === 'reply' ? 'Replying…' : 'Reply'}
              </Button>
              {role === 'owner' ? (
                <Button
                  size="sm"
                  type="button"
                  disabled={busy || !canSend(thread, job, draft)}
                  onClick={() =>
                    void work('send', () =>
                      replyThenSend(thread, drafts.get(draftKey), jobIds, reply, onSend),
                    )
                  }
                >
                  {pending === 'send' ? <Loader2 className="animate-spin" /> : <Bot />}
                  {pending === 'send'
                    ? 'Sending to agent…'
                    : job?.status === 'queued'
                      ? 'Add to request'
                      : 'Send to agent'}
                </Button>
              ) : null}
            </div>
          </ComposerBox>
        </form>
      ) : null}
    </div>
  );
}
