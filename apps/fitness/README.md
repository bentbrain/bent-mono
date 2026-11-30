# Fitness

Plan strength sessions and runs, log workouts with a rest timer, and track food and bodyweight. Sign in at [fitness.bent.build](https://fitness.bent.build). The same account works in [bent Fitness](../fitness-ios/README.md), the iPhone app.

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

Merges don't deploy. Release with `bun run release:vercel` as the [root README](../../README.md#releases) describes. Configure the production database and account access before runtime qualification, and apply `schema.sql` to that database through the reviewed release procedure first. Applying it as the role in the runtime `DATABASE_URL` makes that role the tables' owner, with every privilege. A runtime role that doesn't own them needs `SELECT` and `UPDATE` on `fitness_records_contract`, since each load and save reads it `FOR SHARE`; `SELECT`, `INSERT` and `UPDATE` on `fitness_accounts`; `SELECT` on `fitness_account_deletions` and `fitness_pending_clerk_deletions`; and `SELECT`, `INSERT`, `UPDATE` and `DELETE` on `fitness_records`, `fitness_operations` and `fitness_plan_proposals` under their names for the stored contract. `/api/contract` answers `503` until it has them. It is additive and safe to run again. Exports and illustration reports read the `fitness_illustration_reports` table, so apply the schema before releasing a website that has them, and send a report and download an export from the staged website during qualification. Release that website before an iPhone build with the report sheet, which posts to `/api/app/illustration-reports`.

### Account deletion database grants

A runtime role that does not own the tables needs the record sync privileges above and the following grants for account deletion. Run these as the table owner with the Fitness schema on the search path. Replace `fitness_runtime` with the role in the runtime `DATABASE_URL`.

```sql
GRANT INSERT ON fitness_account_deletions TO fitness_runtime;
GRANT SELECT, INSERT, DELETE ON fitness_account_deletion_receipts TO fitness_runtime;
GRANT INSERT, UPDATE, DELETE ON fitness_pending_clerk_deletions TO fitness_runtime;
GRANT DELETE ON fitness_accounts TO fitness_runtime;
GRANT SELECT, DELETE ON fitness_photos, fitness_health_samples,
  fitness_device_enrollments, fitness_device_sequences,
  fitness_device_issuance_leases, fitness_illustration_reports TO fitness_runtime;
```

If the database retains tables for an earlier records contract, also grant `SELECT` and `DELETE` on those versions of `fitness_records`, `fitness_operations` and `fitness_plan_proposals`. Both record sync and deletion need `USAGE` on the Fitness schema. `/api/contract` checks record sync privileges. During account deletion qualification, verify erasure, receipt recovery and scheduled retry with a disposable account using the runtime role.

### Records contract

The database holds the records contract Fitness stores, in `fitness_records_contract`, and every deployment serves it as the oldest contract pages and iPhone builds must read. A deployment serves at least contract 4. It refuses record loads and saves while the stored contract is newer than `appContract` in `packages/fitness-contracts/src/app.ts`, asking pages to reload, iPhone builds to update and assistants to try again, and while the database holds no stored contract. `GET /api/contract` reports `{"highest", "minimum", "deployment", "database"}`: the highest contract the deployment understands, the minimum it serves now, the Vercel deployment that answered and the identity of the database it reads. It answers `503` in both of those cases, until `schema.sql` adds `database_id`, which loads and saves don't read, and while the role it connects as lacks a privilege loads and saves need. A staged deployment uses the production database, so it serves the same records as production. While the stored contract is 4, a deployment that understands 5 serves contract 4 pages and builds, refuses saves that use the exercises contract 5 added, and leaves them out of the routine editor, the switch from a written exercise and the assistant tools, as the iPhone app does. A page answered by a deployment from before contract 5, whose loads leave out the contract and which refuses the page's saves, asks to be reloaded and keeps its changes in the browser.

Fitness stores records contract 4. Deployments of this code serve contract 4 pages and builds, and they also read and save records correctly when Fitness stores contract 5, under the tables' names for it. The iPhone release builds and submits only while production's `/api/contract` serves the contract the build declares, as the [iPhone app's release steps](../fitness-ios/README.md) describe.

### Provider checks

`bunx playwright test -c playwright.provider.config.ts` runs the sign-in, navigation and assistant checks with a Clerk development application and a synthetic account. They delete that account's rows and store the newest records contract, with the tables under their names for it, in the database `DATABASE_URL` names. So they refuse to run unless that database is kept for them alone and marked once with `COMMENT ON DATABASE <name> IS 'fitness:test-database'`. Never mark the production database, or one that earlier releases also use.
