import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { test, expect } from './fixtures.js';
import { projectSchema, publicJobSchema, threadSchema } from '../src/shared/models.js';

for (const submission of ['toolbar', 'dashboard']) {
  test(`completed frozen work leaves newer owner feedback visibly unsubmitted via ${submission}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.request.post('/api/auth/sign-up/email', {
      data: { name: 'Owner', email: `${randomUUID()}@example.invalid`, password: randomUUID() },
    });
    const project = z.object({ project: projectSchema }).parse(
      await (
        await page.request.post('/api/projects', {
          data: {
            name: 'Map feedback',
            origins: ['http://localhost:14321'],
            theme: { mode: 'light' },
          },
        })
      ).json(),
    ).project;
    const thread = z.object({ thread: threadSchema }).parse(
      await (
        await page.request.post(`/api/projects/${project.id}/threads`, {
          data: {
            body: 'Fix drag selection on the map.',
            context: {
              url: 'http://localhost:14321/',
              viewport: { width: 1280, height: 900 },
              deployment: null,
              anchor: {
                selector: '[data-feedback-id="hero-button"]',
                feedbackId: 'hero-button',
                tag: 'button',
                text: 'Get started',
                label: '',
                rect: { x: 0, y: 0, width: 100, height: 30 },
              },
            },
          },
        })
      ).json(),
    ).thread;
    await page.goto(`http://localhost:14321/?project=${project.id}`);
    await expect
      .poll(() => page.frames().some((frame) => frame.url().includes('/toolbar?')))
      .toBe(true);
    const frame = page.frames().find((frame) => frame.url().includes('/toolbar?'));
    if (!frame) throw new Error('Toolbar missing.');
    await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
    await frame.getByText('Fix drag selection on the map.', { exact: true }).click();
    await frame.getByRole('button', { name: 'Send to agent', exact: true }).click();
    await expect(frame.getByText('Waiting for the agent.')).toBeVisible();
    const credential = z.object({ token: z.string() }).parse(
      await (
        await page.request.post(`/api/projects/${project.id}/credentials`, {
          data: { name: 'Map agent' },
        })
      ).json(),
    );
    const headers = { Authorization: `Bearer ${credential.token}` };
    const claim = z
      .object({ job: publicJobSchema.extend({ snapshot: threadSchema }), lease: z.string() })
      .parse(
        await (
          await page.request.post(`/api/projects/${project.id}/work/claim`, { headers, data: {} })
        ).json(),
      );
    await frame
      .getByLabel('Reply', { exact: true })
      .fill('Also show roads and highways on the map.');
    await frame.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(
      frame.getByText('Also show roads and highways on the map.', { exact: true }),
    ).toBeVisible();
    expect(claim.job.snapshot.messages.map((message) => message.body)).toEqual([
      'Fix drag selection on the map.',
    ]);
    const complete = await page.request.post(`/api/work/${claim.job.id}/complete`, {
      headers,
      data: {
        lease: claim.lease,
        status: 'review',
        body: 'Drag selection fixed. Ready for review.',
      },
    });
    expect(complete.status()).toBe(200);
    await expect(
      frame.getByText('Drag selection fixed. Ready for review.', { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    if (process.env.FEEDBACK_FOLLOWUP_EVIDENCE && submission === 'toolbar') {
      await page.screenshot({
        animations: 'disabled',
        path: `${process.env.FEEDBACK_FOLLOWUP_EVIDENCE}/toolbar.png`,
      });
      await frame.getByRole('button', { name: 'Back to feedback', exact: true }).click();
      await page.screenshot({
        animations: 'disabled',
        path: `${process.env.FEEDBACK_FOLLOWUP_EVIDENCE}/toolbar-list.png`,
      });
      await frame.getByText('Fix drag selection on the map.', { exact: true }).click();
      const dashboard = await page.context().newPage();
      await dashboard.setViewportSize({ width: 1280, height: 900 });
      await dashboard.emulateMedia({ reducedMotion: 'reduce' });
      await dashboard.goto('/');
      await dashboard.getByText('Fix drag selection on the map.', { exact: true }).click();
      await expect(
        dashboard.getByText('Drag selection fixed. Ready for review.', { exact: true }),
      ).toBeVisible();
      await expect(dashboard.getByRole('dialog')).toHaveCSS('opacity', '1');
      await dashboard.screenshot({
        animations: 'disabled',
        path: `${process.env.FEEDBACK_FOLLOWUP_EVIDENCE}/dashboard.png`,
      });
      await dashboard.keyboard.press('Escape');
      await dashboard.screenshot({
        animations: 'disabled',
        path: `${process.env.FEEDBACK_FOLLOWUP_EVIDENCE}/dashboard-list.png`,
      });
      await dashboard.close();
    }
    await expect(frame.getByText(/^1 new comment not sent/)).toBeVisible();
    await expect(
      frame.getByRole('status').filter({ hasText: '1 new comment not sent.' }),
    ).toBeInViewport();
    const send = frame.getByRole('button', { name: 'Send to agent', exact: true });
    await expect(send).toBeEnabled();
    await frame.getByRole('button', { name: 'Back to feedback', exact: true }).click();
    await expect(frame.getByText(/^1 new comment not sent/)).toBeVisible();
    await frame.getByText('Fix drag selection on the map.', { exact: true }).click();
    if (submission === 'dashboard') {
      const dashboard = await page.context().newPage();
      await dashboard.setViewportSize({ width: 1280, height: 900 });
      await dashboard.emulateMedia({ reducedMotion: 'reduce' });
      await dashboard.goto('/');
      await expect(dashboard.getByText(/^1 new comment not sent/)).toBeVisible();
      await dashboard.getByText('Fix drag selection on the map.', { exact: true }).click();
      await expect(
        dashboard.getByRole('status').filter({ hasText: '1 new comment not sent.' }),
      ).toBeInViewport();
      await dashboard.getByRole('button', { name: 'Send to agent', exact: true }).click();
      await expect(dashboard.getByText('Waiting for the agent.')).toBeVisible();
      // The toolbar sees dashboard changes on its next five-second poll, which
      // can land at the end of a five-second assertion. Wait for that poll.
      const poll = page.waitForRequest(
        (request) => new URL(request.url()).pathname === `/api/threads/${thread.id}`,
      );
      await expect(dashboard.getByText(/^1 new comment not sent/)).toHaveCount(0);
      await dashboard.close();
      await (await poll).response();
    } else {
      await send.click();
    }
    await expect(frame.getByText('Waiting for the agent.')).toBeVisible();
    await expect(frame.getByText(/^1 new comment not sent/)).toHaveCount(0);
    const next = z
      .object({ job: publicJobSchema.extend({ snapshot: threadSchema }), lease: z.string() })
      .parse(
        await (
          await page.request.post(`/api/projects/${project.id}/work/claim`, { headers, data: {} })
        ).json(),
      );
    expect(next.job.id).not.toBe(claim.job.id);
    expect(
      next.job.snapshot.messages.some((message) => message.body.includes('roads and highways')),
    ).toBe(true);
    expect(next.job.revision).toBeGreaterThan(thread.revision);
  });
}

test('an owner posts, sends and extends a request without leaving the composer', async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing fixture origin');
  const website = new URL(baseURL);
  website.port = String(Number(website.port) + 1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.request.post('/api/auth/sign-up/email', {
    data: { name: 'Owner', email: `${randomUUID()}@example.invalid`, password: randomUUID() },
  });
  const project = z.object({ project: projectSchema }).parse(
    await (
      await page.request.post('/api/projects', {
        data: { name: 'Composer', origins: [website.origin] },
      })
    ).json(),
  ).project;
  await page.goto(`${website.origin}/?project=${project.id}`);
  await expect(page.locator('[data-feedback-host]')).toBeVisible();
  const frame = page.frames().find((frame) => frame.url().includes('/toolbar?'));
  if (!frame) throw new Error('Toolbar missing.');
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  await frame.getByRole('button', { name: 'New feedback', exact: true }).click();
  await page.locator('h1').click();
  const compose = frame.getByLabel('What would you like to change?');
  await compose.fill('Shorten this heading.');
  // Minimizing keeps the draft.
  await frame.getByRole('button', { name: 'Minimize toolbar', exact: true }).click();
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  await expect(compose).toHaveValue('Shorten this heading.');
  // Minimizing while it sends does not offer to send it twice.
  let release: () => void = () => {
    throw new Error('Gate is not initialized');
  };
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/projects/*/threads', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  await frame.getByRole('button', { name: 'Send to agent', exact: true }).click();
  await frame.getByRole('button', { name: 'Minimize toolbar', exact: true }).click();
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  await expect(frame.getByRole('button', { name: 'Sending to agent…' })).toBeDisabled();
  release();
  await expect(frame.getByText('Waiting for the agent.', { exact: true })).toBeVisible();

  const reply = frame.getByRole('textbox', { name: 'Reply', exact: true });
  const add = frame.getByRole('button', { name: 'Add to request', exact: true });
  await expect(add).toBeDisabled();
  await reply.fill('Posted with the keyboard.');
  await reply.press('ControlOrMeta+Enter');
  await expect(frame.getByText('1 new comment not sent.', { exact: true })).toBeVisible();
  await expect(frame.getByText('Not sent to agent', { exact: true })).toBeVisible();
  await reply.fill('Sent with one click.');
  await frame.getByRole('button', { name: 'Back to feedback', exact: true }).click();
  await frame.getByText('Shorten this heading.', { exact: true }).click();
  await expect(reply).toHaveValue('Sent with one click.');
  await add.click();
  await expect(frame.getByText('Sent with one click.', { exact: true })).toBeInViewport();
  await expect(frame.getByText('Not sent to agent', { exact: true })).toHaveCount(0);
  await expect(reply).toHaveValue('');

  const { jobs } = z
    .object({ jobs: z.array(publicJobSchema) })
    .parse(await (await page.request.get(`/api/projects/${project.id}/work`)).json());
  expect(jobs).toHaveLength(1);
  const credential = z.object({ token: z.string() }).parse(
    await (
      await page.request.post(`/api/projects/${project.id}/credentials`, {
        data: { name: 'Agent' },
      })
    ).json(),
  );
  const claim = z
    .object({ lease: z.string(), job: publicJobSchema.extend({ snapshot: threadSchema }) })
    .parse(
      await (
        await page.request.post(`/api/projects/${project.id}/work/claim`, {
          headers: { Authorization: `Bearer ${credential.token}` },
          data: {},
        })
      ).json(),
    );
  expect(claim.job.snapshot.messages.map((message) => message.body)).toEqual([
    'Shorten this heading.',
    'Posted with the keyboard.',
    'Sent with one click.',
  ]);

  // The agent finishing while the owner writes a follow-up doesn't hold it back.
  await expect(frame.getByText('Agent working', { exact: true })).toBeVisible({ timeout: 15_000 });
  await reply.fill('Now try it in bold.');
  const complete = await page.request.post(`/api/work/${claim.job.id}/complete`, {
    headers: { Authorization: `Bearer ${credential.token}` },
    data: { lease: claim.lease, status: 'review', body: 'Heading shortened.' },
  });
  expect(complete.status()).toBe(200);
  await expect(frame.getByText('Heading shortened.', { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await frame.getByRole('button', { name: 'Send to agent', exact: true }).click();
  await expect(frame.getByText('Waiting for the agent.', { exact: true })).toBeVisible();
});

test('drafts stay with their author and wait for comments the author has not read', async ({
  page,
  playwright,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing fixture origin');
  const website = new URL(baseURL);
  website.port = String(Number(website.port) + 1);
  const signUp = (name: string) => ({
    data: { name, email: `${randomUUID()}@example.invalid`, password: randomUUID() },
  });
  const other = await playwright.request.newContext({ baseURL });
  const member = signUp('Member');
  await other.post('/api/auth/sign-up/email', member);
  await page.request.post('/api/auth/sign-up/email', signUp('Owner'));
  const project = z.object({ project: projectSchema }).parse(
    await (
      await page.request.post('/api/projects', {
        data: { name: 'Shared drafts', origins: [website.origin] },
      })
    ).json(),
  ).project;
  const added = await page.request.post(`/api/projects/${project.id}/members`, {
    data: { email: member.data.email, role: 'member' },
  });
  expect(added.ok()).toBe(true);
  await page.goto(`${website.origin}/?project=${project.id}`);
  await expect(page.locator('[data-feedback-host]')).toBeVisible();
  const frame = page.frames().find((frame) => frame.url().includes('/toolbar?'));
  if (!frame) throw new Error('Toolbar missing.');
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  await frame.getByRole('button', { name: 'New feedback', exact: true }).click();
  await page.locator('h1').click();
  await frame.getByLabel('What would you like to change?').fill('Shorten this heading.');
  const posted = page.waitForResponse(
    (response) => response.url().endsWith('/threads') && response.request().method() === 'POST',
  );
  await frame.getByRole('button', { name: 'Post feedback', exact: true }).click();
  const { thread } = z.object({ thread: threadSchema }).parse(await (await posted).json());
  const reply = frame.getByRole('textbox', { name: 'Reply', exact: true });
  await reply.fill('Owner reply');
  // The owner sends the first comment from another tab, then a member comments.
  const queued = await page.request.post(`/api/threads/${thread.id}/work`, {
    data: { revision: thread.revision, idempotencyKey: randomUUID() },
  });
  expect(queued.status()).toBe(201);
  await other.post(`/api/threads/${thread.id}/messages`, { data: { body: 'Member comment' } });
  await expect(frame.getByText('Member comment', { exact: true })).toBeVisible({ timeout: 15_000 });
  await frame.getByRole('button', { name: 'Minimize toolbar', exact: true }).click();
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  await expect(reply).toHaveValue('Owner reply');
  await frame.getByRole('button', { name: 'Add to request', exact: true }).click();
  await expect(frame.getByText(/Read the newer comments, then send/)).toBeVisible();
  await expect(frame.getByText('Owner reply', { exact: true })).toBeVisible();
  const { jobs } = z
    .object({ jobs: z.array(publicJobSchema) })
    .parse(await (await page.request.get(`/api/projects/${project.id}/work`)).json());
  expect(jobs.map((job) => job.revision)).toEqual([thread.revision]);

  // Someone else signs in on this page without reloading it.
  await reply.fill('Private owner draft');
  await page.context().clearCookies();
  await page.context().addCookies((await other.storageState()).cookies);
  await expect(frame.getByRole('button', { name: 'New feedback', exact: true })).toBeVisible({
    timeout: 15_000,
  });
  let release: () => void = () => {
    throw new Error('Gate is not initialized');
  };
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/threads/*', async (route) => {
    await held;
    await route.continue();
  });
  await frame.getByText('Shorten this heading.', { exact: true }).click();
  // Writing waits for the replies, so nobody answers comments they haven't seen.
  await expect(frame.getByText('Loading replies…', { exact: true })).toBeVisible();
  await expect(reply).toHaveAttribute('readonly', '');
  release();
  await expect(frame.getByText('Member comment', { exact: true })).toBeVisible();
  await expect(reply).toBeEditable();
  await expect(reply).toHaveValue('');
  await other.dispose();
});

test('sending finishes when the visitor changes page, and the reply is locked while it posts', async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing fixture origin');
  const website = new URL(baseURL);
  website.port = String(Number(website.port) + 1);
  await page.request.post('/api/auth/sign-up/email', {
    data: { name: 'Owner', email: `${randomUUID()}@example.invalid`, password: randomUUID() },
  });
  const project = z.object({ project: projectSchema }).parse(
    await (
      await page.request.post('/api/projects', {
        data: { name: 'Page change', origins: [website.origin] },
      })
    ).json(),
  ).project;
  await page.goto(`${website.origin}/?project=${project.id}`);
  await expect(page.locator('[data-feedback-host]')).toBeVisible();
  const frame = page.frames().find((frame) => frame.url().includes('/toolbar?'));
  if (!frame) throw new Error('Toolbar missing.');
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  await frame.getByRole('button', { name: 'New feedback', exact: true }).click();
  await page.locator('h1').click();
  await frame.getByLabel('What would you like to change?').fill('Shorten this heading.');
  await frame.getByRole('button', { name: 'Post feedback', exact: true }).click();
  await expect(frame.getByText('Not sent to agent', { exact: true })).toBeVisible();
  let release: () => void = () => {
    throw new Error('Gate is not initialized');
  };
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/threads/*/messages', async (route) => {
    await held;
    await route.continue();
  });
  const reply = frame.getByRole('textbox', { name: 'Reply', exact: true });
  await reply.fill('Keep it on one line.');
  await frame.getByRole('button', { name: 'Send to agent', exact: true }).click();
  await expect(reply).toHaveAttribute('readonly', '');
  await page.evaluate(() => {
    history.pushState({}, '', '/another-page');
  });
  await expect(frame.getByRole('button', { name: 'New feedback', exact: true })).toBeVisible();
  release();
  await expect(frame.getByText('Sent to agent.', { exact: true })).toBeVisible();
  const { jobs } = z
    .object({ jobs: z.array(publicJobSchema) })
    .parse(await (await page.request.get(`/api/projects/${project.id}/work`)).json());
  expect(jobs).toHaveLength(1);
});
