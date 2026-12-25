import { useEffect, useRef, useState } from 'react';
import { useFeedback } from '../../feedback-queries.js';
import { ArrowUpRight, ExternalLink, MessageCircle, Search, Target, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { messageOf, relativeTime, request } from '../../ui.js';
import { requestWork } from '../../mutations.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Badge } from '../../components/ui/badge.js';
import { Card } from '../../components/ui/card.js';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../../components/ui/sheet.js';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs.js';
import { Empty, PageHeading, Person } from '../../components/common.js';
import { AgentBadge, Conversation, UnsentNote } from '../../components/conversation.js';

import { createDrafts } from '../../drafts.js';
import { useProject } from '../project-layout.js';

export default function FeedbackRoute() {
  const {
    project: p,
    tryDemo,
    user,
    feedbackFilter: filter,
    setFeedbackFilter: setFilter,
    feedbackSearch: search,
    setFeedbackSearch: setSearch,
  } = useProject();
  const [activeId, setActiveId] = useState<string | null>(null);
  const workKeys = useRef(new Map<string, string>());
  const [drafts] = useState(createDrafts);
  const { feedback, detail, threads, jobs, acceptThread, acceptJob } = useFeedback(
    p.id,
    search,
    filter,
    activeId,
  );
  const active = detail.data?.thread ?? threads.find((thread) => thread.id === activeId);
  const failure = feedback.error ?? detail.error;
  useEffect(() => {
    if (failure) toast.error(messageOf(failure));
  }, [failure]);
  const visible = feedback.isPlaceholderData
    ? threads
    : threads.filter((thread) => filter === 'all' || thread.status === filter);
  return (
    <>
      <PageHeading
        title="Feedback"
        description="Review comments pinned across your site and send work to your coding agent."
      >
        <Button className="h-9" onClick={tryDemo}>
          <Target /> Leave feedback <ArrowUpRight />
        </Button>
      </PageHeading>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
          Conversations{' '}
          <span className="ml-1 text-sm font-normal tabular-nums text-muted-foreground">
            {threads.length}
          </span>
        </h2>
        <div className="relative w-full sm:max-w-[260px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => {
              setActiveId(null);
              setSearch(event.target.value);
            }}
            placeholder="Search feedback…"
            aria-label="Search feedback"
            className="h-9 bg-card pl-8 text-[13px]"
          />
        </div>
      </div>
      <div role="status" className="mb-2 min-h-4 text-xs text-muted-foreground">
        {feedback.isFetching ? 'Updating feedback…' : null}
      </div>
      <Card
        aria-busy={feedback.isFetching}
        className="gap-0 overflow-hidden rounded-xl py-0 shadow-2xs"
      >
        <Tabs
          value={filter}
          onValueChange={(value) => {
            if (typeof value === 'string') {
              setActiveId(null);
              setFilter(value);
            }
          }}
        >
          <TabsList
            variant="line"
            className="h-12 w-full justify-start gap-5 border-b border-border bg-muted/20 px-5 sm:gap-6 sm:px-6"
          >
            {[
              { id: 'all', label: 'All feedback' },
              { id: 'open', label: 'Open' },
              { id: 'resolved', label: 'Resolved' },
            ].map((tab) => (
              <TabsTrigger
                key={tab.id}
                value={tab.id}
                className="h-12 flex-none px-0 text-[13px] after:bottom-0"
              >
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {visible.length ? (
          <div className="divide-y divide-border">
            {visible.map((thread) => {
              const first = thread.messages[0];
              const job = jobs.filter((job) => job.threadId === thread.id).at(-1);
              return (
                <Button
                  key={thread.id}
                  variant="ghost"
                  className="h-auto w-full justify-start gap-3 whitespace-normal rounded-none px-5 py-4 text-left font-normal hover:bg-muted/40 sm:px-6"
                  onClick={() => {
                    setActiveId(thread.id);
                  }}
                >
                  <Person name={first?.author ?? ''} />
                  <div className="min-w-0 flex-1">
                    <p
                      data-feedback-content
                      className="line-clamp-2 break-words text-[13px] leading-5 font-medium text-foreground"
                    >
                      {first?.body}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 break-all text-xs text-muted-foreground">
                      <span data-feedback-content className="min-w-0">
                        {first?.author}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span data-feedback-content className="min-w-0 font-mono text-[11px]">
                        {new URL(thread.context.url).pathname}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[11px]">{thread.context.anchor.tag}</span>
                      {thread.status === 'resolved' ? (
                        <Badge variant="secondary" className="h-5 px-2 text-[11px]">
                          Resolved
                        </Badge>
                      ) : null}
                      {job ? <AgentBadge job={job} /> : null}
                      <UnsentNote thread={thread} job={job} />
                    </div>
                  </div>
                  <div className="ml-3 hidden shrink-0 items-center gap-3 text-xs text-muted-foreground sm:flex">
                    <span>{relativeTime(thread.updatedAt)}</span>
                    <span className="flex items-center gap-1 tabular-nums">
                      <MessageCircle className="size-3.5" />
                      {thread.messageCount ?? thread.messages.length}
                    </span>
                  </div>
                </Button>
              );
            })}
          </div>
        ) : feedback.isPending ? (
          <Empty title="Loading feedback…" symbol={<Loader2 className="size-5 animate-spin" />} />
        ) : feedback.isError ? (
          <Empty title="Couldn't load feedback" description={messageOf(feedback.error)}>
            <Button variant="outline" onClick={() => void feedback.refetch()}>
              Try again
            </Button>
          </Empty>
        ) : (
          <Empty
            title={
              search
                ? 'No matching feedback'
                : filter === 'resolved'
                  ? 'No resolved feedback'
                  : 'No feedback'
            }
            description={
              search
                ? 'Try another search.'
                : filter === 'resolved'
                  ? 'Resolved feedback will appear here.'
                  : 'Select an element on the website to leave feedback.'
            }
          >
            {!search && filter !== 'resolved' ? (
              <Button variant="outline" size="sm" onClick={tryDemo}>
                Try on the example website <ExternalLink />
              </Button>
            ) : null}
          </Empty>
        )}
      </Card>
      {feedback.hasNextPage && !feedback.isPlaceholderData ? (
        <Button
          variant="outline"
          className="mt-4"
          disabled={feedback.isFetching}
          onClick={() => void feedback.fetchNextPage()}
        >
          Load earlier conversations
        </Button>
      ) : null}

      <Sheet
        open={!!active}
        onOpenChange={(open) => {
          if (!open) setActiveId(null);
        }}
      >
        <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
          <SheetHeader className="shrink-0 border-b px-4 py-3 pr-12">
            <SheetTitle>Thread</SheetTitle>
            <SheetDescription data-feedback-content className="truncate font-mono text-[11px]">
              {active
                ? `${active.context.url} · ${active.context.viewport.width} × ${active.context.viewport.height}`
                : null}
            </SheetDescription>
          </SheetHeader>
          {active ? (
            <Conversation
              key={`${user.id}:${active.id}`}
              thread={active}
              jobs={jobs.filter((job) => job.threadId === active.id)}
              role={p.role}
              actorId={user.id}
              drafts={drafts}
              onReply={async (body) =>
                acceptThread(
                  await request(`/api/threads/${active.id}/messages`, {
                    method: 'POST',
                    body: { body },
                  }),
                )
              }
              onReact={async (messageId, emoji) => {
                await acceptThread(
                  await request(`/api/threads/${active.id}/reactions`, {
                    method: 'POST',
                    body: { messageId, emoji },
                  }),
                );
              }}
              onSend={async (thread) => {
                const job = await acceptJob(await requestWork(thread, workKeys.current, request));
                if (job.status === 'queued') toast.success('Sent to agent.');
                else toast.message(`Work ${job.status}.`);
              }}
              onResolve={async () => {
                await acceptThread(
                  await request(`/api/threads/${active.id}`, {
                    method: 'PATCH',
                    body: { status: active.status === 'open' ? 'resolved' : 'open' },
                  }),
                );
              }}
              onCancel={async (job) => {
                await acceptJob(
                  await request(`/api/work/${job.id}/cancel`, { method: 'POST', body: {} }),
                );
              }}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}
