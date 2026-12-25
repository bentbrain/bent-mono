import { randomUUID } from 'node:crypto';
import { test, expect } from './fixtures.js';
import { z } from 'zod';
import { projectSchema } from '../src/shared/models.js';

test('a rejected real grant refresh permits explicit reapproval', async ({ page }) => {
  expect(
    (
      await page.request.post('/api/auth/sign-up/email', {
        data: { name: 'Review', email: `${randomUUID()}@example.invalid`, password: randomUUID() },
      })
    ).status(),
  ).toBe(200);
  const project = z.object({ project: projectSchema }).parse(
    await (
      await page.request.post('/api/projects', {
        data: { name: 'Recovery', origins: ['http://localhost:14321'] },
      })
    ).json(),
  ).project;
  await page.route('**/api/me', (route) =>
    route.request().headers().authorization
      ? route.continue()
      : route.fulfill({ status: 401, json: { error: 'Cookie unavailable' } }),
  );
  await page.goto(`http://localhost:14321/?project=${project.id}#feedback-connect`);
  const host = page.locator('[data-feedback-host]');
  await expect(host).toBeVisible();
  const frame = page.frames().find((frame) => frame.url().includes('/toolbar?'));
  if (!frame) throw new Error('Frame missing');
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  const opened = page.waitForEvent('popup');
  await frame.getByRole('button', { name: 'Sign in to Feedback' }).click();
  const popup = await opened;
  await popup.waitForURL(/\/auth\?user_code=/);
  await popup.getByRole('button', { name: 'Approve connection' }).click();
  await expect(popup.getByText('Connection approved.')).toBeVisible();
  await popup.close();
  await expect(frame.getByRole('button', { name: 'New feedback' })).toBeVisible({ timeout: 15000 });
  const rejected = page.waitForResponse(
    (response) => response.url().endsWith('/api/auth/oauth2/token') && response.status() === 400,
  );
  expect(
    (
      await page.request.post('/api/auth/sign-out', {
        headers: { Origin: 'http://localhost:14320' },
        data: {},
      })
    ).status(),
  ).toBe(200);
  await frame.evaluate(() => {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith('feedback-connection:')) continue;
      const record: unknown = JSON.parse(localStorage.getItem(name) ?? 'null');
      if (typeof record !== 'object' || record === null || !('connection' in record)) continue;
      const connection = record.connection;
      if (typeof connection !== 'object' || connection === null || !('expiresAt' in connection))
        continue;
      connection.expiresAt = Date.now() - 1;
      localStorage.setItem(name, JSON.stringify(record));
    }
  });
  await rejected;
  await expect(host).toBeHidden({ timeout: 15000 });
  await page.evaluate(() => {
    location.hash = 'feedback-connect';
  });
  await expect(page).not.toHaveURL(/#feedback-connect/);
  await expect(host).toBeVisible({ timeout: 3000 });
  await expect(frame.getByRole('button', { name: 'Sign in to Feedback' })).toBeVisible();
});

test('sign-out revokes the grant when a refresh is denied meanwhile', async ({ page }) => {
  expect(
    (
      await page.request.post('/api/auth/sign-up/email', {
        data: { name: 'Review', email: `${randomUUID()}@example.invalid`, password: randomUUID() },
      })
    ).status(),
  ).toBe(200);
  const project = z.object({ project: projectSchema }).parse(
    await (
      await page.request.post('/api/projects', {
        data: { name: 'Revocation', origins: ['http://localhost:14321'] },
      })
    ).json(),
  ).project;
  await page.route('**/api/me', (route) =>
    route.request().headers().authorization
      ? route.continue()
      : route.fulfill({ status: 401, json: { error: 'Cookie unavailable' } }),
  );
  await page.goto(`http://localhost:14321/?project=${project.id}#feedback-connect`);
  await expect(page.locator('[data-feedback-host]')).toBeVisible();
  const frame = page.frames().find((frame) => frame.url().includes('/toolbar?'));
  if (!frame) throw new Error('Frame missing');
  await frame.getByRole('button', { name: 'Feedback', exact: false }).click();
  const opened = page.waitForEvent('popup');
  await frame.getByRole('button', { name: 'Sign in to Feedback' }).click();
  const popup = await opened;
  await popup.waitForURL(/\/auth\?user_code=/);
  await popup.getByRole('button', { name: 'Approve connection' }).click();
  await expect(popup.getByText('Connection approved.')).toBeVisible();
  await popup.close();
  await expect(frame.getByRole('button', { name: 'New feedback' })).toBeVisible({ timeout: 15000 });

  let revocations = 0;
  await page.route('**/api/auth/oauth2/revoke', async (route) => {
    revocations++;
    await route.continue();
  });
  // Hold the next refresh, then deny it once sign-out is waiting for the grant.
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  await page.route(`**/api/projects/${project.id}/threads?*`, async (route) => {
    if (held) return route.continue();
    held = true;
    await released;
    await route.fulfill({ status: 403, json: { error: 'Access removed' } });
  });
  await expect.poll(() => held, { timeout: 15000 }).toBe(true);
  // Sign-out revokes under the grant's Web Lock; hold it so the denial lands first.
  await frame.evaluate(
    () =>
      new Promise<void>((granted) => {
        const key = Object.keys(sessionStorage).find((name) => name.startsWith('feedback-embed:'));
        const id = key ? sessionStorage.getItem(key) : null;
        if (!id) throw new Error('Shared grant missing');
        void navigator.locks.request(
          `feedback-connection:${id}`,
          () =>
            new Promise<void>((done) => {
              Object.assign(window, { releaseGrantLock: done });
              granted();
            }),
        );
      }),
  );
  await frame.getByRole('button', { name: 'Sign out', exact: true }).click();
  const denied = page.waitForResponse(
    (response) => response.url().includes('/threads?') && response.status() === 403,
  );
  // Signing out hides project content without waiting for revocation.
  await expect(page.locator('[data-feedback-host]')).toBeHidden();
  release();
  await denied;
  await expect(page.locator('[data-feedback-host]')).toBeHidden();
  await frame.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
  await frame.evaluate(() => {
    const done: unknown = Reflect.get(window, 'releaseGrantLock');
    if (typeof done !== 'function') throw new Error('Grant lock missing');
    Reflect.apply(done, undefined, []);
  });
  await expect.poll(() => revocations, { timeout: 15000 }).toBe(1);
});
