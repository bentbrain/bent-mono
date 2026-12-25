import { MessageCircle, Plus, Target } from 'lucide-react';
import type { Thread } from '../../shared/models.js';
import type { Work } from '../agent-status.js';
import { relativeTime } from '../ui.js';
import { Empty } from './common.js';
import { AgentBadge, UnsentNote } from './conversation.js';
import { Button } from './ui/button.js';

export function PageThreads({
  threads,
  jobs,
  canPost,
  onOpen,
  onSelect,
  onLoadEarlier,
}: {
  threads: Thread[];
  jobs: Work[];
  canPost: boolean;
  onOpen: (thread: Thread) => void;
  onSelect: () => void;
  onLoadEarlier: (() => void) | null;
}) {
  return (
    <>
      <div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2.5">
        <span className="eyebrow">On this page</span>
        {canPost ? (
          <Button variant="outline" size="xs" onClick={onSelect}>
            <Plus className="size-3" />
            New feedback
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
        {threads.length ? (
          threads.map((thread) => {
            const job = jobs.filter((job) => job.threadId === thread.id).at(-1);
            const count = thread.messageCount ?? thread.messages.length;
            return (
              <Button
                key={thread.id}
                variant="ghost"
                className="h-auto w-full flex-col items-start gap-1.5 whitespace-normal rounded-none px-4 py-3 text-left font-normal hover:bg-muted/50"
                onClick={() => {
                  onOpen(thread);
                }}
              >
                <span
                  data-feedback-content
                  className="line-clamp-2 text-[13px] leading-5 font-medium text-foreground"
                >
                  {thread.messages[0]?.body}
                </span>
                <span className="flex w-full flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground">
                  <span data-feedback-content>{thread.messages[0]?.author}</span>
                  <span aria-hidden="true">·</span>
                  <span>{relativeTime(thread.updatedAt)}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className="flex items-center gap-1 tabular-nums"
                    title={`${count} ${count === 1 ? 'message' : 'messages'}`}
                  >
                    <MessageCircle className="size-3" />
                    {count}
                  </span>
                </span>
                {job || thread.unsubmittedMessageCount ? (
                  <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    {job ? <AgentBadge job={job} /> : null}
                    <UnsentNote thread={thread} job={job} />
                  </span>
                ) : null}
              </Button>
            );
          })
        ) : (
          <Empty
            title="No feedback yet"
            description="Select any element on this page to start a conversation."
            symbol={<Target className="size-5" />}
          >
            {canPost ? (
              <Button size="sm" onClick={onSelect}>
                <Plus />
                Leave feedback
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">You have view-only access.</p>
            )}
          </Empty>
        )}
        {onLoadEarlier ? (
          <Button variant="ghost" className="m-4" size="sm" onClick={onLoadEarlier}>
            Load earlier feedback
          </Button>
        ) : null}
      </div>
    </>
  );
}
