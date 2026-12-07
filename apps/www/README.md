# bent.build

The Next.js landing website for [bent.build](https://bent.build) and `www.bent.build`.

- Lists apps built by bent.build, on bent.build subdomains and other domains. Hovering a name on desktop shows a phone preview, and selecting it opens desktop and phone screenshots in the site's light or dark theme, a description, access notes, a link to the live site and, when its source is public, a link to the code on GitHub.
- Stores each app's metadata, screenshots and source URL in [`lib/apps.ts`](lib/apps.ts), rendered by `components/showcase`.
- Bundles fonts locally with `next/font/local` and imports shared design tokens from `@bent/design-tokens`.

## Analytics

[`instrumentation-client.ts`](instrumentation-client.ts) starts PostHog when `NEXT_PUBLIC_POSTHOG_KEY` is set. `next.config.ts` routes requests through `/ingest` on the site's own domain. In the `bent.build` project:

- Web Analytics reports page views, referrers, UTM parameters and visitor location.
- Product Analytics groups `$autocapture` clicks by `interaction` and `app_id`. Expanding an app, collapsing it, opening its site and opening its source are distinct interactions. Footer links use `destination` to distinguish GitHub and X.
- Heatmaps show click locations and scroll depth. Session Replay shows how visitors navigate and interact during a page visit. The replay recorder loads from the site's own JavaScript chunks, so privacy filter lists that block PostHog's hosted recorder script leave replay running.

PostHog keeps analytics state in page memory. Each full page load starts a fresh anonymous session. Event URLs, heatmap URLs, and recorded page URLs use the page path without the query string or fragment. UTM values have their own attribution fields. HTTP referrers sent to the analytics proxy carry only the site origin. The SDK respects Do Not Track, masks form values in replays, and disables replay capture of console logs and network diagnostics. The PostHog project discards client IP addresses after adding location data to each event.

The Vercel project sets `NEXT_PUBLIC_POSTHOG_KEY` for production deployments only, so local and preview builds send no events. To test analytics locally, set the variable when starting the development server:

```sh
NEXT_PUBLIC_POSTHOG_KEY=phc_... bun run --cwd apps/www dev
```

## Feedback toolbar

The root layout loads the [feedback toolbar](../toolbar/README.md) from `toolbar.bent.build` after the page goes idle. The toolbar is hidden by default and appears for signed-in members of the project. Opening a page with `#feedback-connect` shows the connection panel, which the toolbar dashboard's **Installation** page links to. [`.feedback-toolbar.json`](.feedback-toolbar.json) holds the public service URL and project ID, and links local agent tools to the same project. Agent credentials stay in private user configuration outside the repository.

## Development

Use Node 24 and Bun 1.4.4. Install dependencies once from the monorepo root, then start the development server:

```sh
bun install --frozen-lockfile
bun run --cwd apps/www dev
```

The development site opens at `http://localhost:3000`.

## Screenshots

Each app has a desktop and a mobile screenshot in `assets/screenshots`, named `<app>-desktop.webp` and `<app>-mobile.webp`. Capture desktop at 1440 × 900 and mobile at 390 × 844, both at 2× scale in the light theme, then save them as WebP at 1600 × 1000 and 780 × 1688. When a mobile screenshot's top edge is not white, set the app's `mobile.statusBar` in `lib/apps.ts` to that colour so the phone status bar matches.

When an app has a dark theme, capture the same view in it as `<app>-desktop-dark.webp` and `<app>-mobile-dark.webp`, and set them as the screenshots' `dark` images. The homepage shows the screenshots that match its colour scheme. Set `mobile.darkStatusBar` to the dark screenshot's top-edge colour when it isn't black.

This repository is public. Capture public pages or local runs with synthetic data. Screenshots may show only people who have agreed to appear, and must not show account details, locations, vehicle data or private guide content.

## Checks

Run the application checks from the repository root:

```sh
bun run --cwd apps/www lint
bun run --cwd apps/www typecheck
bun run --cwd apps/www knip
bun run --cwd apps/www build
```

## Deployment

Configure the Vercel project root as `apps/www` and install dependencies from the monorepo root using the pinned Bun bootstrap. Preserve its current domain mapping and deployment controls.
