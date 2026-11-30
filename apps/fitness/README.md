# Fitness

Plan strength sessions and runs, log workouts with a rest timer, and track food and bodyweight. Open [fitness.bent.build](https://fitness.bent.build) with an invited account. The same account works in [bent Fitness](../fitness-ios/README.md), the iPhone app.

<img src="../www/assets/screenshots/fitness-desktop.webp" width="720" alt="Fitness week view on desktop with two completed sessions, today's Strength B workout, weekly totals and the exercise list.">

## What it does

Ket, the blue kettlebell, changes expression as you work out.

- **Week.** A repeating week of strength sessions, runs and rest days. New accounts start with an A/B dumbbell plan. Once you're set up, you can accept a plan an assistant proposes for your equipment. Drag sessions to other days, or reset the week to the repeating plan.
- **Workouts.** Log each set with weight, reps or seconds and reps in reserve. Rest and session timers keep running across reloads. Once every set reaches the top of its range on each side, at the same load, with control and two or more reps in reserve, Fitness suggests the next step: the next dumbbell or kettlebell size you have, a set increment on a barbell, machine or cable, a stronger band, or a harder variation for timed exercises. Suggestions and Last time prefer the latest session that recorded the exercise the same way: reps or seconds, each side or not, and the same load type.
- **Exercises.** The catalogue has 30 exercises for dumbbells, barbells, machines, cables and bodyweight. Each has setup steps, form cues and a YouTube tutorial, and 18 have a six-panel AI-generated illustration based on the video, so watch the video before trying a new movement. If a picture looks wrong, Report a problem with this illustration, under it, sends the app owner a reason and an optional note, and the owner checks reported pictures against their videos. When the catalogue has nothing that fits, an assistant can propose an exercise written for your account, using equipment such as a kettlebell or band. It shows as "Written by your assistant", with written steps and a link to find a demonstration on YouTube. When the catalogue adds the same exercise, recorded the same way, its page can offer to switch your routines and planned sessions to the catalogue entry, and earlier results recorded the same way count toward it. [docs/assistants.md](docs/assistants.md#custom-exercises) lists the conditions.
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

[`.env.example`](.env.example) lists every setting. `FITNESS_ALLOWED_EMAILS` holds the invited addresses, each matching the account's verified primary email, and an empty list lets nobody in. Keep development and production databases and Clerk applications separate.

Shared schemas, domain rules and exercise guides live in `@bent/fitness-contracts`, which the iPhone app also uses. Every control is a [UI SDK](https://ui-sdk.dev) part, from the `@bent/ui/sdk/*` entries or `@ui-sdk/react`, so browser agents can see and use it. `bun run lint` refuses raw `button`, `input`, `select`, `textarea`, `details`, `summary`, `dialog`, `progress` and `meter` elements and Base UI imports under `src`, and names the part to use instead. `e2e/agent.spec.ts` checks that every control on each screen is named and that an agent's step reaches it by its name, or by its region and name, such as `Main navigation > Week`. Give a new control a name whose words don't appear in another control's name on the same screen, or put it in a named `PageRegion`. Any user-visible change needs the matching change in the iPhone app; see `.agents/skills/fitness-platform-parity`.

## Connect an assistant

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

Merges don't deploy. Release with `bun run release:vercel` as the [root README](../../README.md#releases) describes. Configure the production database and invited accounts before runtime qualification, and apply `schema.sql` to that database through the reviewed release procedure first. It is additive and safe to run again. Exports and illustration reports read the `fitness_illustration_reports` table, so apply the schema before releasing a website that has them, and send a report and download an export from the staged website during qualification. Release that website before an iPhone build with the report sheet, which posts to `/api/app/illustration-reports`.

### Records contract

The database holds the records contract Fitness stores, in `fitness_records_contract`, and every deployment serves it as the oldest contract pages and iPhone builds must read. A deployment serves at least contract 4. It refuses record loads and saves while the stored contract is newer than `appContract` in `packages/fitness-contracts/src/app.ts`, asking pages to reload, iPhone builds to update and assistants to try again, and while the database holds no stored contract. `GET /api/contract` reports `{"highest", "minimum", "deployment", "database"}`: the highest contract the deployment understands, the minimum it serves now, the Vercel deployment that answered and the identity of the database it reads. It answers `503` in both of those cases, and until `schema.sql` adds `database_id`; loads and saves don't read that column. A staged deployment uses the production database, so it serves the same records as production. While the stored contract is 4, a deployment that understands 5 serves contract 4 pages and builds, refuses saves that use the exercises contract 5 added, and leaves them out of the routine editor, the switch from a written exercise and the assistant tools, as the iPhone app does. A page answered by a deployment from before contract 5, whose loads leave out the contract and which refuses the page's saves, asks to be reloaded and keeps its changes in the browser.

#### Raising the records contract

To raise it to 5:

1. Apply `schema.sql`, then release the website that understands 5. It serves contract 4 until the raise and supports 5, so it keeps serving after it. Its runtime qualification records `/api/contract` from the staged deployment, and `https://fitness.bent.build/api/contract` then reports `"highest": 5` and `"minimum": 4`.
2. Release the iPhone build that declares 5 to TestFlight with Deploy Fitness iOS. The release refuses to build or submit until production's `/api/contract` reports a `highest` of at least 5, so that build only meets a website that marks each save's reply as a first save or a repeat.
3. Confirm testers can install that TestFlight build.
4. Freeze production: hold every production promotion, rollback and alias change for the Fitness project on Vercel. One person owns the freeze and runs the raise.
5. From `apps/fitness`, with the production `DATABASE_URL` and `gh` signed in, run `bun run contract:raise 5 --testflight-build <number> --production-frozen`.
6. Decide from its exit code and the facts it printed last: the stored contract, production's last sample, and the stored contract after that sample:
   - Exit 0: Fitness stores 5 before and after the sample, and production reads the same database and reports minimum 5. End the freeze.
   - "Another raise holds the stored records contract.": keep the freeze until that run finishes, then go back to step 5 to confirm.
   - Production's last sample is a valid range from the same database whose `highest` is below the stored contract: production runs code that doesn't support it. Keep the freeze, promote a deployment built from current main through the guarded release route, which the freeze allows, and go back to step 5. With the stored contract as the target, that run changes nothing and takes a fresh sample.
   - The raise was refused, Fitness stores 4 before and after the sample, and production reads the same database and reports minimum 4: nothing changed, and the facts before them say why, such as a failed sample, a missing TestFlight run or busy tables. End the freeze, deal with that cause and start again at step 4.
   - Only an argument refusal printed: nothing ran. Correct the arguments and go back to step 5.
   - Anything else: keep the freeze and investigate by hand before any promotion. That includes "Production uses a different database."; a `minimum` below or above the stored contract while `highest` supports it; a failed sample; a stored contract that couldn't be read or that changed during the final sample; and any result after a committed raise that isn't exit 0. Check `fitness_records_contract` in the production database, production's `/api/contract` and which database production uses.

The command prints only the facts it observed, in order, then a line pointing to this section. It never lowers the stored contract. `fitness_records_contract` holds the database's identity, `database_id`, which `schema.sql` generates once and nothing changes, and `/api/contract` reports it as `database`. The command samples production's `/api/contract` before it changes anything, again after the GitHub check, and with every lock held as the last step before it commits. Each sample refuses redirects, gives up after five seconds and counts only a `200` reply with whole numbers `1 <= minimum <= highest`, a `deployment` and a `database`; the iPhone release reads `/api/contract` the same way. A sample counts for the raise only when its `database` is the command's own; otherwise it says "Production uses a different database.". Until the commit, a failed sample, one whose `highest` is below the target, or one whose `minimum` isn't the stored contract, read under the lock for the last one, stops the raise with nothing changed. Before raising, GitHub must show a successful Deploy Fitness iOS run of a main commit whose `appContract` is the target or newer, whose archive check logged the build number `--testflight-build` names.

After all database work, the command reads the stored contract, checks that no other raise holds it, takes a fresh sample and reads the stored contract again. It exits 0 only when both reads are the target, no other raise held it, and the sample reads the same database and reports the target as its minimum. Two runs at once stay consistent: the raise transaction takes the stored contract with `FOR UPDATE NOWAIT` and decides from the value it reads under that lock, so the tables move once and the other run finds the contract already raised. The command's SQL sets nothing outside a transaction: each statement outside one stands alone, and `SET LOCAL` runs only inside one.

It then raises the contract in one transaction. While loads, saves or earlier code hold the stored contract or the tables, each statement gives up after two seconds and the whole raise tries again after a growing pause, up to 40 times, then stops with nothing changed. It takes the lock on the stored contract, so loads and saves that read it first finish and new ones wait, renames `fitness_records`, `fitness_operations` and `fitness_plan_proposals` to `<name>_c5`, with their keys, indexes and constraints, and leaves a tombstone view under each earlier name. Every read and write of a tombstone fails with "Fitness has been updated to records contract 5…", so code written for an earlier contract can't read or save records in any deployment, preview or build, whatever its credentials. This code names the tables for the contract each transaction reads. `schema.sql` creates them under the names for the stored contract and leaves tombstones alone, so applying it again is safe; an earlier release's `schema.sql` stops at its first index on a tombstone and changes nothing. With every lock held, its last step before it commits samples production once more. `/api/contract` reads the stored contract without a lock, so it answers while the raise holds it.

A promotion or rollback during the raise is not allowed. What it risks depends on whether the deployment production switches to supports the stored contract. A deployment whose code doesn't support the stored contract fails every load and save on the tombstones, with nothing lost; a deployment that supports it, such as the one released in step 1, keeps serving. The samples detect only a switch to a deployment that doesn't support the target. A switch between deployments that support it is harmless and passes them. A switch that lands after the sample before the commit is caught only by the final sample, after the raise has committed. A switch and its reversal that both fall between two samples can't be seen by any sample. Pages and builds older than contract 5 that reach a deployment that supports it are asked to reload or update.

A deployment whose code doesn't support the stored contract, reached through its own URL or a rollback, can't read or save records. Its pages show the tombstone's message, "Fitness has been updated to records contract 5…", where they show sync errors. iPhone builds it serves get "Fitness had a problem. Try again shortly." and keep their changes queued, and assistants get "Fitness could not complete this request. Try again shortly." Its logs record `fitness.app.failed` and `fitness.mcp.tool_failed` with the error name `PostgresError`, and the database's log records the tombstone's message. Release forward rather than rolling back to one.

### Provider checks

`bunx playwright test -c playwright.provider.config.ts` runs the sign-in, navigation and assistant checks with a Clerk development application and a synthetic account. They delete that account's rows and raise the stored records contract, moving the tables as a raise does, in the database `DATABASE_URL` names. So they refuse to run unless that database is kept for them alone and marked once with `COMMENT ON DATABASE <name> IS 'fitness:test-database'`. Never mark the production database, or one that earlier releases also use.
