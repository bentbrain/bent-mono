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
  const reviewed = thread([message('one')]);
  const draft = { text: 'mine', seen: new Set(['one', 'old']) };
  const jobs = new Set(['job']);
  const sent: Thread[] = [];
  const send = (value: Thread) => {
    sent.push(value);
    return Promise.resolve();
  };
  const after = (...added: Thread['messages']) =>
    replyThenSend(
      reviewed,
      draft,
      jobs,
      () => Promise.resolve(thread([message('one'), ...added])),
      send,
    );
  await after(message('mine'));
  // Agent results are not someone else's comment, whoever the connector signed in as.
  await after(message('result', 'agent'), message('mine'));
  await after(message('job'), message('mine'));
  assert.equal(sent.length, 3);
  await assert.rejects(after(message('theirs'), message('mine')), /Read the newer comments/);
  await assert.rejects(
    after(message('job'), message('theirs'), message('mine')),
    /Read the newer comments/,
  );
  // A resumed run replaced its earlier result, so there are no more messages than before.
  const reordered = thread([message('one'), message('theirs'), message('mine')]);
  await assert.rejects(
    replyThenSend(
      reviewed,
      { text: 'mine', seen: new Set(['one', 'old', 'older']) },
      jobs,
      () => Promise.resolve(reordered),
      send,
    ),
    /Read the newer comments/,
  );
  await replyThenSend(reviewed, draft, jobs, () => Promise.resolve(null), send);
  assert.equal(sent.length, 3);
  const empty = { text: '  ', seen: new Set<string>() };
  await replyThenSend(reviewed, empty, jobs, () => assert.fail('Nothing to post'), send);
  assert.deepEqual(sent.at(-1), reviewed);
});
