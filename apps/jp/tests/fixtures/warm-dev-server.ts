import { chromium, expect, type FullConfig } from '@playwright/test';

// A fresh astro dev server compiles each page and its client code on the first
// visit. Load the public and owner pages once before the tests, so the first
// test in every shard starts on a warm server like the tests after it.
export default async function warmDevServer(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('Browser tests need a baseURL');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL });
    await page.route('https://toolbar.bent.build/embed.js', (route) =>
      route.fulfill({ contentType: 'application/javascript', body: '' }),
    );
    const setup = await page.request.post('/_emdash/api/setup/dev-bypass', {
      headers: { 'X-EmDash-Request': '1', Origin: baseURL },
      data: {},
    });
    expect(setup.ok()).toBe(true);
    const hydrated = () =>
      // Astro removes `ssr` from an island once it has hydrated.
      expect(page.locator('astro-island[ssr]')).toHaveCount(0, {
        timeout: 60_000,
      });
    await page.goto('/');
    await hydrated();
    await page.goto('/_emdash/api/auth/dev-bypass?redirect=/owner/media');
    await page.waitForURL('**/owner/media');
    await hydrated();
  } finally {
    await browser.close();
  }
}
