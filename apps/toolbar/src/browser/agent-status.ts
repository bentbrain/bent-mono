import type { z } from 'zod';
import type { publicJobSchema, Thread } from '../shared/models.js';

export type Work = z.infer<typeof publicJobSchema>;
export interface AgentStatus {
  label: string;
  detail: string;
  tone: 'neutral' | 'working' | 'attention' | 'review' | 'verified';
}

// One status per request, so a thread never shows competing badges.
export function agentStatus(job: Work, now = Date.now()): AgentStatus {
  if (job.status === 'cancelled')
    return { label: 'Cancelled', detail: 'The agent request was cancelled.', tone: 'neutral' };
  if (job.status === 'queued')
    return job.attention === 'unclaimed'
      ? {
          label: 'Waiting for runner',
          detail: 'No agent has picked this up in 10 minutes. Check that its schedule is running.',
          tone: 'attention',
        }
      : { label: 'Queued', detail: 'Waiting for the agent.', tone: 'neutral' };
  if (job.status === 'running')
    return (job.leaseExpiresAt ?? 0) < now
      ? {
          label: 'Runner disconnected',
          detail: 'Check its local run record before you cancel or send again.',
          tone: 'attention',
        }
      : {
          label: 'Agent working',
          detail: 'The result will appear in this thread.',
          tone: 'working',
        };
  if (job.delivery?.details.stage === 'verified')
    return {
      label: 'Verified in production',
      detail: 'The change is live and checked.',
      tone: 'verified',
    };
  if (job.attention === 'remaining')
    return {
      label: 'Work remaining',
      detail: 'Some requirements are unfinished.',
      tone: 'attention',
    };
  if (job.status === 'failed')
    return {
      label: 'Run interrupted',
      detail: 'Inspect the run before you send again.',
      tone: 'attention',
    };
  return {
    label: 'Ready for review',
    detail: 'Resolve this, or reply with changes.',
    tone: 'review',
  };
}

// List entries carry only the first comment until the full thread loads.
export function isLoaded(thread: Thread): boolean {
  return thread.messageCount === undefined || thread.messages.length >= thread.messageCount;
}

// Requests freeze every comment so far, so unsent ones are always the latest human comments.
// A connector signed in as a person posts its result under the request's own ID.
export function firstUnsentMessage(thread: Thread, jobIds: ReadonlySet<string>): string | null {
  let remaining = thread.unsubmittedMessageCount ?? 0;
  let first: string | null = null;
  for (const message of thread.messages.toReversed()) {
    if (remaining === 0) break;
    if (message.kind !== 'human' || jobIds.has(message.id)) continue;
    first = message.id;
    remaining--;
  }
  return first;
}

export function canSend(thread: Thread, job: Work | undefined, draft: string): boolean {
  if (!isLoaded(thread) || job?.status === 'running') return false;
  if (draft.trim() || thread.unsubmittedMessageCount) return true;
  return (
    !job ||
    ['failed', 'cancelled'].includes(job.status) ||
    (job.status === 'review' && Boolean(job.delivery?.details.remaining.length))
  );
}

// Compared by ID, because a resumed run replaces its earlier result and changes the order.
export const messageIds = (thread: Thread): ReadonlySet<string> =>
  new Set(thread.messages.map(({ id }) => id));

// Sending approves the comments the owner has read. If someone else commented after the owner
// started typing, the owner reads that comment before it reaches an agent. Agent results don't
// count, including those a connector posts under a person's name with the request's ID.
export async function replyThenSend(
  reviewed: Thread,
  draft: { text: string; seen: ReadonlySet<string> | null },
  jobIds: ReadonlySet<string>,
  reply: () => Promise<Thread | null>,
  send: (thread: Thread) => Promise<void>,
): Promise<void> {
  if (!draft.text.trim()) return send(reviewed);
  const posted = await reply();
  if (!posted) return;
  const added = posted.messages.filter(
    (message) =>
      message.kind === 'human' && !jobIds.has(message.id) && !draft.seen?.has(message.id),
  );
  if (added.length > 1)
    throw new Error('Your reply is posted. Read the newer comments, then send to the agent.');
  return send(posted);
}
