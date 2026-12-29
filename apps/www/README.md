# bent.build

Liam Cullen’s portfolio at [bent.build](https://bent.build) and `www.bent.build` runs on Next.js.

- Hover over a letter in the name to see its pixel version. Select the name to switch all the letters at once.
- Browse projects in a grid or list. Each project opens in a dialog with phone and desktop screenshots, access requirements and a link to the live site. Ultrawide monitors show the same details in a column beside the projects, and watches show the phone screenshot. Public projects link to their source and the GitHub repository visitors can star.
- Share a project using its URL fragment, such as [#trackmap](https://bent.build/#trackmap). [#contact](https://bent.build/#contact) lets visitors start an email or copy the address. On a watch, it starts an email.
- Update projects in [`lib/apps.ts`](lib/apps.ts), gallery artwork in [`components/showcase/cover.tsx`](components/showcase/cover.tsx) and the enquiry address in [`lib/contact.ts`](lib/contact.ts).
- The site bundles fonts locally with `next/font/local` and imports shared design tokens from `@bent/design-tokens`.

## Layouts

The homepage picks a layout from the shape of the window as well as its width. [`app/globals.css`](app/globals.css) defines each one as a Tailwind variant.

| Variant  | Screens                                                            | Layout                                                                |
| -------- | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| None     | Phones, a closed foldable, portrait tablets and monitors           | One column with the name on two lines                                 |
| `desk`   | Laptops, desktops and square windows                               | One column with the name on one line                                  |
| `split`  | An open foldable, landscape tablets and phones, very short windows | Two equal pages that meet at the centre, clear of a fold              |
| `canvas` | Ultrawide monitors                                                 | Three columns on one screen, with project details beside the projects |
| `low`    | Ultrawide monitors under 850px tall                                | `canvas` with the projects in two rows                                |
| `watch`  | Watches                                                            | One project fills most of the screen                                  |

The first project takes two grid cells and the contact tile takes one, so ten projects fill complete rows of 2, 3, 4 or 6. Check the last row after adding or removing a project. Change the `canvas` query in [`lib/use-canvas.ts`](lib/use-canvas.ts) whenever the variant changes.

The `disabled-adaptations` meta tag in [`app/layout.tsx`](app/layout.tsx) makes Apple Watch use its real screen width.

## GitHub activity

The intro counts public pull requests by `bentbrain` that merged since Monday at midnight in Brisbane, and shows the count once it reaches 20. Select the count to see the matching pull requests on GitHub.

[`/api/activity`](app/api/activity/route.ts) returns the weekly count and the matching GitHub search URL. The count refreshes hourly.

## Agent access

The homepage links to the [agent guide](https://www.bent.build/AGENTS.md) and the [profile](https://www.bent.build/api/profile) through HTML metadata and a `Link` response header. Requests for the homepage that accept `text/markdown` receive the agent guide as Markdown, and browsers receive the HTML page. The homepage also includes schema.org `Person` data built from the profile. `robots.txt` points crawlers to a sitemap that lists the homepage.

The [Agents page](https://www.bent.build/agents) and [llms.txt](https://www.bent.build/llms.txt) describe the read-only JSON endpoints. Anyone can read them. They request `noindex` to keep them out of search results.

Edit public professional details in [`lib/profile.ts`](lib/profile.ts). The full profile, skills and experience responses all use that file. Keep each role’s dates and examples separate from personal projects.

The site uses shadcn/ui with Vercel UI SDK and the shared `@bent/ui` controls. Browsers with WebMCP can call `read_professional_profile` to fetch the same JSON as `/api/profile`. The UI SDK bridge lets agents inspect the controls and switch project views and lettering.

## Analytics

[`instrumentation-client.ts`](instrumentation-client.ts) starts PostHog when `NEXT_PUBLIC_POSTHOG_KEY` is set. `next.config.ts` routes requests through `/ingest` on the site's own domain. In the `bent.build` project:

- Web Analytics reports page views, referrers, UTM parameters and visitor location.
- Product Analytics groups `$autocapture` clicks by `interaction` and `app_id`. Project links distinguish site visits, source views and clicks on Star on GitHub. Contact links record clicks to open the contact form, start an email or copy the address. Social links use `destination` to distinguish GitHub and X.
- Heatmaps show click locations and scroll depth. Session Replay shows how visitors navigate and interact during a page visit. The replay recorder loads from the site's own JavaScript chunks, so privacy filter lists that block PostHog's hosted recorder script leave replay running.

PostHog keeps analytics state in page memory. Each full page load starts a fresh anonymous session. Event URLs, heatmap URLs, and recorded page URLs use the page path without the query string or fragment. UTM values have their own attribution fields. HTTP referrers sent to the analytics proxy carry only the site origin. The SDK respects Do Not Track, masks form values in replays, and disables replay capture of console logs and network diagnostics. The PostHog project discards client IP addresses after adding location data to each event.

The Vercel project sets `NEXT_PUBLIC_POSTHOG_KEY` for production deployments only, so local and preview builds send no events. To test analytics locally, set the variable when starting the development server:

```sh
NEXT_PUBLIC_POSTHOG_KEY=phc_... bun run --cwd apps/www dev
```

## Feedback toolbar

The root layout loads the [feedback toolbar](../toolbar/README.md) from `toolbar.bent.build` after the page goes idle. The toolbar is hidden by default and appears for signed-in members of the project. Opening a page with `#feedback-connect` shows the connection panel, which the toolbar dashboard's **Installation** page links to. [`.feedback-toolbar.json`](.feedback-toolbar.json) holds the public service URL and project ID, and links local agent tools to the same project. Agent credentials stay in private user configuration outside the repository.

## Development

Use Node 24 and Bun 1.4.5. Install dependencies once from the monorepo root, then start the development server:

```sh
bun install --frozen-lockfile
bun run --cwd apps/www dev
```

The development site opens at `http://localhost:3000`.

## Screenshots

Each app has a desktop and a mobile screenshot in `assets/screenshots`, named `<app>-desktop.webp` and `<app>-mobile.webp`. Capture desktop at 1440 × 900 and mobile at 390 × 844, both at 2× scale in the light theme, then save them as WebP at 1600 × 1000 and 780 × 1688. When a mobile screenshot's top edge is not white, set the app's `mobile.statusBar` in `lib/apps.ts` to the matching Tailwind background utility, for example `bg-[#f5f5f5]`.

When an app has a dark theme, capture the same view in it as `<app>-desktop-dark.webp` and `<app>-mobile-dark.webp`, and set them as the screenshots' `dark` images. The project dialog shows the screenshots that match the site's colour scheme. Set `mobile.darkStatusBar` to a matching dark variant such as `dark:bg-[#171914]` when the top edge is a colour other than black.

This repository is public. Capture public pages or local runs with synthetic data. Screenshots may show only people who have agreed to appear, and must not show account details, locations, vehicle data or private guide content.

## Checks

Run the application checks from the repository root:

```sh
bun run --cwd apps/www lint
bun run --cwd apps/www typecheck
bun run --cwd apps/www test
bun run --cwd apps/www knip
bun run --cwd apps/www build
```

## Deployment

Configure the Vercel project root as `apps/www` and install dependencies from the monorepo root using the pinned Bun bootstrap. Preserve its current domain mapping and deployment controls.
