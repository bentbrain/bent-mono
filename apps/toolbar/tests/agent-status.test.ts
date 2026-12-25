import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentStatus,
  canSend,
  firstUnsentMessage,
  replyThenSend,
} from '../src/browser/agent-status.js';
import type { Work } from '../src/browser/agent-status.js';
import type { Thread } from '../src/shared/models.js';

const message = (id: string, kind: 'human' | 'agent' = 'human'): Thread['messages'][number] => ({
  id,
  actorId: 'owner',
  author: 'Owner',
  kind,
  body: id,
  createdAt: '2026-12-01T00:00:00.000Z',
  reactions: [],
});
const thread = (messages: Thread['messages'], unsubmittedMessageCount = 0): Thread => ({
  id: 'thread',
  projectId: 'project',
  context: {
    url: 'https://example.com/',
    viewport: { width: 1280, height: 800 },
    deployment: null,
    anchor: {
      selector: 'h1',
      feedbackId: null,
      tag: 'h1',
      text: 'Heading',
      label: '',
      rect: { x: 0, y: 0, width: 1, height: 1 },
    },
  },
  status: 'open',
  messages,
  unsubmittedMessageCount,
  revision: messages.length,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});
const job = (status: Work['status'], extra: Partial<Work> = {}): Work => ({
  id: 'job',
  projectId: 'project',
  threadId: 'thread',
  requestedBy: 'owner',
  revision: 1,
  status,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  claimedBy: null,
  leaseExpiresAt: null,
  runId: null,
  result: null,
  ...extra,
});

void test('the unsent marker skips agent messages and connector results', () => {
  const messages = [message('one'), message('job'), message('two'), message('note', 'agent')];
  assert.equal(firstUnsentMessage(thread(messages, 1), new Set(['job'])), 'two');
  assert.equal(firstUnsentMessage(thread(messages, 2), new Set(['job'])), 'one');
  assert.equal(firstUnsentMessage(thread(messages, 0), new Set(['job'])), null);
});

void test('a running request shows as working even with requirements left', () => {
  const running = job('running', { attention: 'remaining', leaseExpiresAt: 2000 });
  assert.equal(agentStatus(running, 1000).label, 'Agent working');
  assert.equal(agentStatus(running, 3000).label, 'Runner disconnected');
});

void test('sending needs the full thread, something to send and no active run', () => {
  const open = thread([message('one')], 1);
  assert.equal(canSend(open, undefined, ''), true);
  assert.equal(canSend({ ...open, messageCount: 2 }, undefined, 'More'), false);
  assert.equal(canSend(open, job('running'), 'More'), false);
  assert.equal(canSend(open, job('queued'), ''), true);
  assert.equal(canSend(thread([message('one')]), job('queued'), ''), false);
  assert.equal(canSend(thread([message('one')]), job('review'), ''), false);
  assert.equal(canSend(thread([message('one')]), job('failed'), ''), true);
});

void test('a comment that arrives while the owner replies is not sent unread', async () => {
  const reviewed = thread([message('one')], 1);
  const sent: Thread[] = [];
  const send = (value: Thread) => {
    sent.push(value);
    return Promise.resolve();
  };
  const own = thread([message('one'), message('mine')], 2);
  await replyThenSend(reviewed, { text: 'mine', seen: 1 }, () => Promise.resolve(own), send);
  assert.deepEqual(sent, [own]);
  const raced = thread([message('one'), message('theirs'), message('mine')], 3);
  await assert.rejects(
    replyThenSend(reviewed, { text: 'mine', seen: 1 }, () => Promise.resolve(raced), send),
    /Read the newer comments/,
  );
  // Polling showed the other comment after typing began, so it still counts as unread.
  const polled = thread([message('one'), message('theirs')], 2);
  await assert.rejects(
    replyThenSend(polled, { text: 'mine', seen: 1 }, () => Promise.resolve(raced), send),
    /Read the newer comments/,
  );
  await replyThenSend(reviewed, { text: 'mine', seen: 1 }, () => Promise.resolve(null), send);
  assert.equal(sent.length, 1);
  await replyThenSend(
    reviewed,
    { text: '  ', seen: 1 },
    () => assert.fail('Nothing to post'),
    send,
  );
  assert.deepEqual(sent.at(-1), reviewed);
  // An agent's result that arrives meanwhile is not someone else's comment.
  const finished = thread([message('one'), message('result', 'agent'), message('mine')], 1);
  await replyThenSend(reviewed, { text: 'mine', seen: 0 }, () => Promise.resolve(finished), send);
  assert.deepEqual(sent.at(-1), finished);
});
