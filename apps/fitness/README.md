# Fitness

Plan strength sessions and runs, log workouts with a rest timer, and track food and bodyweight. Sign in at [fitness.bent.build](https://fitness.bent.build). The same account works in [bent Fitness](../fitness-ios/README.md), the iPhone app.

<img src="../www/assets/screenshots/fitness-desktop.webp" width="720" alt="Fitness week view on desktop with two completed sessions, today's Strength B workout, weekly totals and the exercise list.">

## What it does

Ket, the blue kettlebell, changes expression as you work out.

- **Week.** A repeating week of strength sessions, runs and rest days. New accounts start with an A/B dumbbell plan. Once you're set up, you can accept a plan an assistant proposes for your equipment. Drag sessions to other days, or reset the week to the repeating plan.
- **Workouts.** Log each set with weight, reps or seconds and reps in reserve. Rest and session timers keep running across reloads. Once every set reaches the top of its range on each side, at the same load, with control and two or more reps in reserve, Fitness suggests the next step: the next dumbbell or kettlebell size you have, a set increment on a barbell, machine or cable, a stronger band, or a harder variation for timed exercises. Suggestions and Last time prefer the latest session that recorded the exercise the same way: reps or seconds, each side or not, and the same load type.
- **Exercises.** The catalogue has nine dumbbell exercises and a forearm plank. Each has setup steps, form cues, a YouTube tutorial and a six-panel AI-generated illustration based on the video, so watch the video before trying a new movement. If a picture looks wrong, Report a problem with this illustration, under it, sends the app owner a reason and an optional note, and the owner checks reported pictures against their videos. When the catalogue has nothing that fits, an assistant can propose an exercise written for your account, using equipment such as a barbell, machine, cable, kettlebell or band. It shows as "Written by your assistant", with written steps and a link to find a demonstration on YouTube. When the catalogue adds the same exercise, recorded the same way, its page can offer Use the illustrated guide. That switches your routines and planned sessions to the catalogue entry, and earlier results recorded the same way count toward it. [docs/assistants.md](docs/assistants.md#custom-exercises) lists the conditions.
- **Food.** Calories and protein against your targets, plus carbs, fat and fibre if you track them. Saved meals log in one tap.
- **Progress.** Sessions by week, best sets per exercise and a bodyweight trend. Correct, remove or restore past workouts.
- **Assistants.** ChatGPT, Claude and other MCP clients can log food, weigh-ins and runs, change targets, and propose a training plan for you to accept.
- **Apple Health.** The iPhone app imports weigh-ins and runs. An Apple Shortcut can send weigh-ins.

Settings → Export downloads your settings, entries, workout history, corrections, plan proposals, illustration reports and equipment photos as one JSON file. Let changes finish saving first, and store the file privately. If a save conflicts with another device, export the pending changes before choosing the cloud version, which replaces them.

## Development

Use Node 24 and Bun 1.4.4. You need a Clerk development application and a Neon development database. Link the `fitness` Vercel project and pull its development environment into `apps/fitness/.env.local`, then:

```sh
bun install --frozen-lockfile
cd apps/fitness
bun run db:migrate
bun run dev
```

[`.env.example`](.env.example) lists every setting. Invitation-only access uses `FITNESS_ALLOWED_EMAILS` to match each account's verified primary email. With `FITNESS_PUBLIC_SIGNUP=enabled`, any Clerk account with a verified primary email can use Fitness. Keep development and production databases and Clerk applications separate.

Shared schemas, domain rules and exercise guides live in `@bent/fitness-contracts`, which the iPhone app also uses. Every control is a [UI SDK](https://ui-sdk.dev) part, from the `@bent/ui/sdk/*` entries or `@ui-sdk/react`, so browser agents can see and use it. `bun run lint` refuses raw `button`, `input`, `select`, `textarea`, `details`, `summary`, `dialog`, `progress` and `meter` elements and Base UI imports under `src`, and names the part to use instead. `e2e/agent.spec.ts` checks that every control on each screen is named and that an agent's step reaches it by its name, or by its region and name, such as `Main navigation > Week`. Give a new control a name whose words don't appear in another control's name on the same screen, or put it in a named `PageRegion`. Any user-visible change needs the matching change in the iPhone app; see `.agents/skills/fitness-platform-parity`.

## iPhone beta

Open [the iPhone beta page](https://fitness.bent.build/beta) when enrollment is open. Create a Fitness account or sign in, then open the TestFlight invitation on your iPhone. Install bent Fitness and sign in with the same account.

For a self-service beta, set the Clerk application to [Open access](https://clerk.com/docs/guides/secure/restricting-access) and require email verification. In the Fitness environment, set `FITNESS_PUBLIC_SIGNUP=enabled` and set `FITNESS_TESTFLIGHT_URL` to the [public link for an external TestFlight group](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/) with an approved build. Qualify a fresh signup, email verification, Apple enrollment and same-account iPhone sign-in before sharing the beta page.

## Delete your account

In Settings, choose **Delete account**, then confirm on the Fitness website. Fitness deletes your sign-in and the account's stored data. Export anything you want to keep first, and sign out of the iPhone app and clear Fitness site data in other browsers to remove their offline copies.

Apply `schema.sql` and set the production Vercel `CRON_SECRET` before releasing account deletion. If Clerk is temporarily unavailable, Fitness keeps the deletion request and retries it daily. In Clerk's **User & authentication → User model**, turn off Clerk's built-in **Allow users to delete their accounts** option so deletion goes through Fitness. Qualify the flow with a fresh disposable account, including reverification for each enabled sign-in method. Check that the saved records and Clerk sign-in were removed.

## Connect an assistant

Choose **Set up with an assistant** during first-run setup or in Settings. Pick an MCP client, connect Fitness, and paste the setup prompt. The assistant interviews you about your training and proposes a plan. Open the proposal in Fitness to review and accept it.

Add `https://fitness.bent.build/api/mcp` as a custom connector in ChatGPT or Claude, then sign in and approve access. Scripts can use an API key from Manage account → API keys, sent as `Authorization: Bearer <key>`.

Or send the assistant to `https://fitness.bent.build/llms.txt`, which explains how to connect and set up training.

## Reference

- [docs/assistants.md](docs/assistants.md): the MCP server, scopes, Clerk setup, plan proposals and browser agents.
- [docs/app-api.md](docs/app-api.md): `/api/app`, which the iPhone app uses.
- [docs/apple-health.md](docs/apple-health.md): Health import, device keys, enrolling iPhones and the Apple Shortcut.
- [guide-sources/README.md](guide-sources/README.md): adding a catalogue exercise's guide, illustration and source record. Give its entry in `packages/fitness-contracts/src/catalogue.ts` the `aliases` it goes by, so an assistant-written exercise under one of those names can match it.
- `/privacy` is the iPhone app's privacy policy and works without signing in.

## Checks and release

```sh
bun run lint
bun run typecheck
bun run test
bun run build
bun run knip
bun run test:browser
```

Run tests from `apps/fitness` with Bun 1.4.4 first on `PATH`; an older Bun stops the run. `test`, `test:integration` and `fixtures:wire` stop after 15 minutes; `FITNESS_TEST_DEADLINE_MS` changes the limit in milliseconds. `bun run test:integration` runs the Postgres tests against `FITNESS_TEST_DATABASE_URL`, a disposable database whose user can create schemas and roles. `bun run fixtures:wire` rewrites the iPhone sync reply fixtures after an intended change, and needs the same database variable.

Merges don't deploy. Release with `bun run release:vercel` as the [root README](../../README.md#releases) describes. Configure the production database and account access before runtime qualification, and apply `schema.sql` to that database through the reviewed release procedure first. It is additive and safe to run again. Exports and illustration reports read the `fitness_illustration_reports` table, so apply the schema before releasing a website that has them, and send a report and download an export from the staged website during qualification. Release that website before an iPhone build with the report sheet, which posts to `/api/app/illustration-reports`.
