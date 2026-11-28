# Fitness

Plan dumbbell strength sessions and runs, log workouts with a rest timer, and track food and bodyweight. Open [fitness.bent.build](https://fitness.bent.build) with an invited account. The same account works in [bent Fitness](../fitness-ios/README.md), the iPhone app.

<img src="../www/assets/screenshots/fitness-desktop.webp" width="720" alt="Fitness week view on desktop with two completed sessions, today's Strength B workout, weekly totals and the exercise list.">

## What it does

- **Week.** A repeating A/B dumbbell plan with runs and rest days. Drag sessions to other days, or reset the week to the repeating plan.
- **Workouts.** Log each set with weight, reps or seconds and reps in reserve. Rest and session timers keep running across reloads. Fitness suggests more weight once every set reaches the top of its range with control and two or more reps in reserve.
- **Exercises.** Each exercise has setup steps, form cues, a six-panel illustration and a YouTube tutorial. The illustrations are AI-generated, so watch the video before trying a new movement.
- **Food.** Calories and protein against your targets, plus carbs, fat and fibre if you track them. Saved meals log in one tap.
- **Progress.** Sessions by week, best sets per exercise and a bodyweight trend. Correct, remove or restore past workouts.
- **Assistants.** ChatGPT, Claude and other MCP clients can log food, weigh-ins and runs, change targets, and propose a training plan for you to accept.
- **Apple Health.** Weigh-ins and runs import from the iPhone app or an Apple Shortcut.

Settings exports everything in the account as one JSON file, equipment photos included.

## Development

Use Node 24 and Bun 1.4.4. You need a Clerk development application and a Neon development database. Link the `fitness` Vercel project and pull its development environment into `.env.local`, then:

```sh
bun install --frozen-lockfile
cd apps/fitness
bun run db:migrate
bun run dev
```

[`.env.example`](.env.example) lists every setting. `FITNESS_ALLOWED_EMAILS` holds the invited addresses, and an empty list lets nobody in. Keep development and production databases and Clerk applications separate.

Shared schemas, domain rules and exercise guides live in `@bent/fitness-contracts`, which the iPhone app also uses. Controls come from `@bent/ui`. Any user-visible change needs the matching change in the iPhone app; see `.agents/skills/fitness-platform-parity`.

## Connect an assistant

Add `https://fitness.bent.build/api/mcp` as a custom connector in ChatGPT or Claude, then sign in and approve access. Scripts can use an API key from Manage account → API keys, sent as `Authorization: Bearer <key>`.

Or send the assistant to `https://fitness.bent.build/llms.txt`, which explains how to connect and set up training.

## Reference

- [docs/assistants.md](docs/assistants.md): the MCP server, scopes, Clerk setup, plan proposals and browser agents.
- [docs/app-api.md](docs/app-api.md): `/api/app`, which the iPhone app uses.
- [docs/apple-health.md](docs/apple-health.md): Health import, device keys, enrolling iPhones and the Apple Shortcut.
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

Run tests from `apps/fitness` with Bun 1.4.4 first on `PATH`; an older Bun stops the run. Test runs stop after 15 minutes; `FITNESS_TEST_DEADLINE_MS` changes the limit in milliseconds. Set `FITNESS_TEST_DATABASE_URL` to a disposable Postgres to run the integration tests; its user needs to create schemas and roles. `bun run fixtures:wire` rewrites the iPhone sync reply fixtures after an intended change.

Merges don't deploy. Release with `bun run release:vercel` as the root README describes. Apply `schema.sql` to the production database first. It is additive and safe to run again.
