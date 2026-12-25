import assert from 'node:assert/strict';
import test from 'node:test';
import { createDrafts, postDraft } from '../src/browser/drafts.js';

void test('a draft keeps its text and comment count until it posts', async () => {
  const drafts = createDrafts();
  let changes = 0;
  const stop = drafts.subscribe(() => changes++);
  drafts.update('thread', { text: 'Reply', seen: 2 });
  await assert.rejects(
    postDraft(drafts, 'thread', () => Promise.reject(new Error('Offline'))),
    /Offline/,
  );
  assert.deepEqual(drafts.get('thread'), { text: 'Reply', seen: 2, pending: '' });
  assert.equal(await postDraft(drafts, 'thread', (body) => Promise.resolve(body)), 'Reply');
  assert.equal(drafts.get('thread').text, '');
  assert.equal(changes, 2);
  stop();
});

void test('text typed while a reply posts is kept and counts only that reply as read', async () => {
  const drafts = createDrafts();
  drafts.update('thread', { text: 'First', seen: 1 });
  await postDraft(drafts, 'thread', () => {
    drafts.update('thread', { text: 'Second' });
    return Promise.resolve(null);
  });
  assert.deepEqual(drafts.get('thread'), { text: 'Second', seen: 2, pending: '' });
});

void test('clearing drafts while a reply posts does not bring the text back', async () => {
  const drafts = createDrafts();
  drafts.update('thread', { text: 'Private', seen: 1, pending: 'reply' });
  await assert.rejects(
    postDraft(drafts, 'thread', () => {
      drafts.clear();
      return Promise.reject(new Error('Signed out'));
    }),
  );
  drafts.update('thread', { pending: '' });
  assert.equal(drafts.get('thread').text, '');
});
