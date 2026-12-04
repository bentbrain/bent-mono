# Fitness

Plan strength sessions and runs, log workouts with a rest timer, and track food and bodyweight. Sign in at [fitness.bent.build](https://fitness.bent.build). The same account works in [bent Fitness](../fitness-ios/README.md), the iPhone app.

<img src="../www/assets/screenshots/fitness-desktop.webp" width="720" alt="Fitness week view on desktop with two completed sessions, today's Strength B workout, weekly totals and the exercise list.">

## What it does

Ket, the blue kettlebell, changes expression as you work out.

- **Week.** A repeating week of strength sessions, runs and rest days. New accounts start with an A/B dumbbell plan. Once you're set up, you can accept a plan an assistant proposes for your equipment. Drag sessions to other days, or reset the week to the repeating plan. Days with a started or recorded session stay as they are.
- **Workouts.** Log each set with weight, reps or seconds and reps in reserve. Rest and session timers keep running across reloads. Once every set reaches the top of its range on each side, at the same load, with control and two or more reps in reserve, Fitness suggests the next step: the next dumbbell or kettlebell size you have, a set increment on a barbell, machine or cable, a stronger band, or a harder variation for timed exercises. Suggestions and Last time prefer the latest session that recorded the exercise the same way: reps or seconds, each side or not, and the same load type.
- **Exercises.** The catalogue has 30 exercises for dumbbells, barbells, machines, cables and bodyweight. Each has setup steps, form cues and a YouTube tutorial, and 18 have a six-panel AI-generated illustration based on the video, so watch the video before trying a new movement. If a picture looks wrong, Report a problem with this illustration, under it, sends the app owner a reason and an optional note, and the owner checks reported pictures against their videos. When the catalogue has nothing that fits, an assistant can propose an exercise written for your account, using equipment such as a kettlebell or band. It shows as "Written by your assistant", with written steps and a link to find a demonstration on YouTube. When the catalogue adds the same exercise, recorded the same way, its page can offer to switch your routines and planned sessions to the catalogue entry, and earlier results recorded the same way count toward it. [docs/assistants.md](docs/assistants.md#custom-exercises) lists the conditions.
- **Food.** Calories and protein against your targets, plus carbs, fat and fibre if you track them. Saved meals log in one tap.
- **Progress.** Sessions by week, best sets per exercise and a bodyweight trend. Correct, remove or restore past workouts.
- **Assistants.** ChatGPT, Claude and other MCP clients can log food, weigh-ins and runs, change targets, and propose a training plan for you to accept.
- **Apple Health.** The iPhone app imports weigh-ins and runs. An Apple Shortcut can send weigh-ins.

Settings → Export downloads your settings, entries, workout history, corrections, plan proposals, illustration reports and equipment photos as one JSON file. Let changes finish saving first, and store the file privately. When Fitness has been updated since the page loaded, the export asks you to reload the page first. If a save conflicts with another device, export the pending changes before choosing the cloud version, which replaces them.

## Development

Use Node 24 and Bun 1.4.4. You need a Clerk development application and a Neon development database. Link the `fitness` Vercel project and pull its development environment into `apps/fitness/.env.local`, then:

```sh
bun install --frozen-lockfile
cd apps/fitness
bun run db:migrate
bun run dev
```

[`.env.example`](.env.example) lists every setting. Invitation-only access uses `FITNESS_ALLOWED_EMAILS` to match each account's verified primary email. With `FITNESS_PUBLIC_SIGNUP=enabled`, any Clerk account with a verified primary email can use Fitness. Keep development and production databases and Clerk applications separate.

Shared schemas, domain rules and exercise guides live in `@bent/fitness-contracts`, which the iPhone app also uses. Every control is a [UI SDK](https://ui-sdk.dev) part, from the `@bent/ui/sdk/*` entries or `@ui-sdk/react`, so browser agents can see and use it. `bun run lint` refuses raw `button`, `input`, `select`, `textarea`, `details`, `summary`, `dialog`, `progress` and `meter` elements and Base UI or Radix imports under `src`, and names the part to use instead. `e2e/agent.spec.ts` checks that every control on each screen is named and that an agent's step reaches it by its name, or by its region and name, such as `Main navigation > Week`. Give a new control a name whose words don't appear in another control's name on the same screen, or put it in a named `PageRegion`. Any user-visible change needs the matching change in the iPhone app; see `.agents/skills/fitness-platform-parity`.

## iPhone beta

Open [the iPhone beta page](https://fitness.bent.build/beta) when enrollment is open. Create a Fitness account or sign in, then open the TestFlight invitation on your iPhone. Install bent Fitness and sign in with the same account.

For a self-service beta, set the Clerk application to [Open access](https://clerk.com/docs/guides/secure/restricting-access) and require email verification. In the Fitness environment, set `FITNESS_PUBLIC_SIGNUP=enabled` and set `FITNESS_TESTFLIGHT_URL` to the [public link for an external TestFlight group](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/) with an approved build. Qualify a fresh signup, email verification, Apple enrollment and same-account iPhone sign-in before sharing the beta page.

## Delete your account

In Settings, choose **Delete account**, then confirm on the Fitness website. Fitness deletes your sign-in and the account's stored data. When Fitness has been updated since the page loaded, it asks you to reload the page and deletes nothing until you confirm again. Export anything you want to keep first, and sign out of the iPhone app and clear Fitness site data in other browsers to remove their offline copies.

Apply `schema.sql` and set the production Vercel `CRON_SECRET` before releasing account deletion. If Clerk or the photo bucket is temporarily unavailable, Fitness keeps the deletion request and retries it daily. In Clerk's **User & authentication → User model**, turn off Clerk's built-in **Allow users to delete their accounts** option so deletion goes through Fitness. Qualify the flow with a fresh disposable account, including reverification for each enabled sign-in method. Check that the saved records and Clerk sign-in were removed.

## Equipment photos

Fitness keeps each photo's name, type and account in Postgres and its bytes in a private Cloudflare R2 bucket, reached through R2's S3-compatible API. Object keys are SHA-256 digests of the account, the photo ID and a random value, so they name neither. Set these in the Vercel `fitness` project and in `.env.local`:

- `FITNESS_R2_ACCOUNT_ID`: the Cloudflare account ID, 32 hexadecimal characters.
- `FITNESS_R2_ACCESS_KEY_ID` and `FITNESS_R2_SECRET_ACCESS_KEY`: an R2 API token with Object Read & Write on that bucket only.
- `FITNESS_PHOTOS_BUCKET`: the bucket's name. Keep public access and custom domains off.

While any of them is unset or malformed, uploads and reads of photos stored in the bucket answer `503` with "Equipment photos are unavailable right now. Try again later.", and so does an export of an account with photos there. Listing and removing photos, records, sync, exports of other accounts, account deletion and `/api/contract` work as usual. Photos saved before the bucket keep their bytes in `fitness_photos.bytes`, and Fitness reads them from there until they move.

An upload reserves a new object in `fitness_pending_photo_deletions` for one hour, writes it, then names it in the photo's row and ends the reservation in one transaction. Only that upload can name the object, and only while its reservation stands. The write is presigned as of the reservation and valid for 10 minutes, so R2 refuses one that starts later. When any statement removes a row that names an object, or changes its key, a trigger queues the object in the same transaction. Each queued object names the bucket that holds it, and Fitness removes it only from that bucket, once the change commits; the daily account deletion job removes those left behind, waiting until a reservation's hour ends. An object queued in a bucket other than the configured one stays queued, and the job logs `fitness.photos.queued_elsewhere` with their count, until Fitness runs with that bucket's settings again. Cleanup never removes an entry in `fitness_pending_photo_deletions` whose `location` is empty; set it to the bucket that holds the object, in the form `fitness_photo_bucket` records. Account deletion revokes the account's reservations, removes its objects and reports the deletion pending until none remain, retrying daily as it does for the Clerk sign-in. Erasure from a release before the photo bucket can't finish while the account has objects queued, so it asks the person to try again, and the deletion request stays pending until the objects are gone. An export reads the account's photos from the bucket before it starts, so it answers `503` rather than stopping part way. If the bucket refuses or times out an upload, the upload answers `503` too.

`fitness_photo_bucket` records the bucket that holds the first photo an upload or move stores, in the transaction that saves the photo's row. Uploads and moves with any other bucket are refused, so a photo row never names an object where reads can't find it, and reads and exports of photos in the bucket answer `503`. Photos saved in Postgres stay readable. Keep that bucket for as long as the database holds photos. The provider checks upload a photo, so give them a development bucket and a development database; their cleanup removes the photos' objects and stops when it can't.

### Moving photos to the bucket

Release in this order:

1. Create the bucket and its API token, and set the four variables for the `fitness` project's production environment.
2. Run **Deploy Fitness Database** with `operation` set to `migrate`. `schema.sql` adds `object_key`, lets `bytes` be null, checks that each row has one of the two, and adds the removal queue and its trigger. The live website keeps saving and reading photos with their bytes.
3. If the runtime role doesn't own the tables, grant it `SELECT`, `INSERT` and `DELETE` on `fitness_photos`, `SELECT`, `INSERT`, `UPDATE` and `DELETE` on `fitness_pending_photo_deletions`, and `SELECT` and `INSERT` on `fitness_photo_bucket`, as [the runtime grants](#checks-and-release) list. `/api/contract` answers `503` until it has them, so the next step's qualification waits for them.
4. Run or resume **Deploy Vercel** for Fitness. New uploads go to the bucket.
5. From `apps/fitness`, with `DATABASE_URL` set to the production database owner connection, `FITNESS_DATABASE_SCHEMA` if production uses one, and the four variables, run `bun run photos:move`. It prints how many photos are in Postgres and in the bucket and changes nothing; it doesn't check the bucket settings. Then run `bun run photos:move --apply`. Each photo is copied, read back and checked before its row names the object and clears `bytes`, one photo at a time. It prints counts only and exits 1 when a photo failed; run it again to carry on, until it reports no photos left in Postgres.

Deployments from before step 4 read only `bytes`, so once photos are in the bucket, release forward rather than rolling back to one.

## Connect an assistant

Choose **Set up with an assistant** during first-run setup or in Settings. Pick an MCP client, connect Fitness, and paste the setup prompt. The assistant interviews you about your training and proposes a plan. Open the proposal in Fitness to review and accept it.

Add `https://fitness.bent.build/api/mcp` as a custom connector in ChatGPT or Claude, then sign in and approve access. Scripts can use an API key from Manage account → API keys, sent as `Authorization: Bearer <key>`.

Or send the assistant to `https://fitness.bent.build/llms.txt`, which explains how to connect and set up training.

## Reference

- [docs/design.md](docs/design.md): the Chalk & Volt palette, light and dark mode, type and spacing scales, and which components to use. The iPhone app shares it.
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

When Fitness inputs change on `main`, the enabled **Deploy Vercel** workflow stages the website after **Quality** passes and promotes it after runtime checks pass. Those checks cover the home page, `/api/contract`, the OAuth issuer, the production iPhone OAuth client and an unlisted client, and access controls on `/api/export` and `/api/app/illustration-reports`. The production issuer and client must match `FITNESS_OAUTH_ISSUER` and `FITNESS_OAUTH_CLIENT_ID` in EAS. See the [repository release instructions](../../README.md#releases).

Exercise guide pictures are served from the asset bucket at `https://assets.bent.build/fitness/exercise-guides/`. When a change adds pictures to `public/exercise-guides/manifest.json`, upload them with `bun scripts/guide-pictures.ts upload` before merging. Deploy Vercel promotes Fitness only once the staged deployment and the bucket serve every picture the manifest lists. Release the iPhone app after the website. [guide-sources/README.md](guide-sources/README.md#guide-pictures) has the steps.

For a schema change, run **Deploy Fitness Database** on `main` with `operation` set to `migrate` and the full qualified commit SHA. The workflow proves the live site reads the database and schema it will migrate, then applies `schema.sql` in one transaction. Run or resume **Deploy Vercel** for Fitness after the migration so it can qualify the staged website.

Fitness keeps a receipt for each save, so a repeated request never applies twice. A record save's receipt holds its status, the revision it saved and whether it removed the record, and a repeat answers with the record as Fitness has it now. An assistant request's receipt answers a repeat with its result for 30 days, and a plan proposal's at any time. A later repeat fails without changing anything. Each record save from the website or iPhone app, and each new assistant request, compacts up to 20 of the account's eligible receipts: record save receipts from earlier releases, which hold a copy of the record, at any age, and assistant results past 30 days. A compacted assistant receipt keeps its request ID and fingerprint, with the connection's newest addition batch for undo. Apply `schema.sql` before releasing, since `/api/contract` answers `503` until the receipt indexes exist. To compact every account's receipts, run `bun run receipts:compact` with the production `DATABASE_URL` to print counts, then run it again with `--apply`. It compacts in batches of 200, each under the account's lock, so you can stop it and run it again.

Configure `fitness-database-production` with `main` as the allowed deployment branch and a required reviewer. Store the production database owner connection as the environment secret `FITNESS_DATABASE_OWNER_URL`. Set the environment variable `FITNESS_DATABASE_SCHEMA` to the schema production uses if it differs from `public`. The owner role needs ownership of Fitness's tables and contract objects, with `USAGE` and `CREATE` on the schema and the read, write, trigger and function execution privileges needed by the migration and raise.

A runtime role that doesn't own the tables needs `USAGE` on the Fitness schema and these grants for website qualification. Run them as the table owner with the Fitness schema on the search path. Replace `fitness_runtime` with the role in the runtime `DATABASE_URL`.

```sql
GRANT SELECT, UPDATE (singleton) ON fitness_records_contract TO fitness_runtime;
GRANT SELECT, INSERT, UPDATE ON fitness_accounts, fitness_health_samples,
  fitness_illustration_reports TO fitness_runtime;
GRANT SELECT ON fitness_account_deletions, fitness_pending_clerk_deletions TO fitness_runtime;
GRANT SELECT, INSERT, DELETE ON fitness_photos TO fitness_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_records, fitness_operations,
  fitness_plan_proposals, fitness_pending_photo_deletions TO fitness_runtime;
GRANT SELECT, INSERT ON fitness_photo_bucket TO fitness_runtime;
```

Reads lock the stored contract `FOR SHARE`, which needs `UPDATE` on its `singleton` column. Leave out other `UPDATE` grants on `fitness_records_contract` so the website can't change the stored contract. Uploads add photo rows and reserve their objects in `fitness_pending_photo_deletions`, removing a photo deletes its row, and uploads record the bucket in `fitness_photo_bucket`. `bun run photos:move` changes photo rows, so it runs with the table owner connection.

`/api/contract` answers `503` until the runtime grants and schema are ready. During manual qualification, send an illustration report and download an export from the staged website. Release the website before a TestFlight build that uses its APIs.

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
GRANT SELECT, INSERT, UPDATE, DELETE ON fitness_pending_photo_deletions TO fitness_runtime;
GRANT SELECT, INSERT ON fitness_photo_bucket TO fitness_runtime;
```

Both record sync and deletion need `USAGE` on the Fitness schema. `/api/contract` checks record sync privileges. During account deletion qualification, verify erasure, receipt recovery and scheduled retry with a disposable account using the runtime role.

### Records contract

The database holds the records contract Fitness stores, in `fitness_records_contract`, and every deployment serves it as the oldest contract pages and iPhone builds must read. A deployment serves at least contract 4. It refuses record loads and saves while the stored contract is newer than `appContract` in `packages/fitness-contracts/src/app.ts`, asking pages to reload, iPhone builds to update and assistants to try again, and while the database holds no stored contract. `GET /api/contract` reports the highest contract the deployment understands, the minimum it serves now, the Vercel deployment that answered, the identity of the database it reads and the other fields [the app API reference](docs/app-api.md#contract-version) lists. It answers `503` while the role it connects as lacks a privilege loads and saves need, and until `schema.sql` adds every column it reads, `database_id` and `raise_nonce` included, and the indexes it uses to find receipts. A staged deployment uses the production database, so it serves the same records as production. While the stored contract is 4, a deployment that understands 5 serves contract 4 pages and builds, refuses saves that use the exercises contract 5 added, and leaves them out of the routine editor, the switch from a written exercise and the assistant tools, as the iPhone app does. A page answered by a deployment from before contract 5, whose loads leave out the contract and which refuses the page's saves, asks to be reloaded and keeps its changes in the browser.

Structured runs use records contract 6. Release the website and the TestFlight build that declare 6, then raise the active contract to 6 in Deploy Fitness Database. Once Fitness stores 6, the run editor and assistant proposals can save named run steps.

Additional sessions on a date use records contract 7. Release the website and confirm testers can install the TestFlight build that declares 7, then raise the active contract to 7 in Deploy Fitness Database. Once Fitness stores 7, open a date in Week and choose **Add session** to plan another strength workout, easy run or structured run.

Nutrition sources, confidence and saved serving weights use records contract 8. Release the website and confirm testers can install the TestFlight build that declares 8 before raising the active contract to 8 in Deploy Fitness Database. Fitness shows these details with the meal's nutrition on the website and iPhone.

The **Speak cues on Apple Watch** choice uses records contract 9. Release the website and confirm testers can install the TestFlight build that declares 9 before raising the active contract to 9 in Deploy Fitness Database. Once Fitness stores 9, **Run cues** appears on the **Repeating week** settings page on the website and iPhone, and connected assistants can change it with `fitness_update_run_cues`.

Fitness's tables live in one schema, `FITNESS_DATABASE_SCHEMA`, a lowercase identifier, or `public` when it's unset. Fitness works on the basis that only Fitness deployments and Fitness's own scripts connect to its database, each using that schema. Every database transaction the website, the iPhone API, assistants, Apple Health imports, scheduled jobs, account deletion, exports and the scripts in `scripts/` run starts by setting its search_path to that schema, then `pg_catalog`, then `pg_temp`, and by declaring the records contract its code understands in `fitness.contract`. Both settings last only until the transaction ends, and both are sent with its first query in one round trip. Every query names Fitness's tables qualified with the schema, so a missing table or an unusable schema makes the query fail rather than reach a temporary table or another schema. Every function `schema.sql` defines, apart from the constant `fitness_contract_floor()`, sets its own search_path to `pg_catalog`, then `pg_temp`, and names Fitness's objects qualified with the schema. `bun run db:migrate` creates the tables in that schema and refuses when the database has no schema by that name.

The write guard in `schema.sql` refuses changes from code that declares an older contract than the stored one. Code that declares none counts as contract 4. A trigger before every insert, update, delete and truncate on these tables, even one that changes no rows, fails with SQLSTATE `FC001` and a message such as "Fitness stores records contract 5, and this code declares 4, so it can't change Fitness's records. Release the current version of Fitness.":

- `fitness_records`: the synced records every reader loads.
- `fitness_operations`: a receipt for each save, which keeps a repeated save from applying twice.
- `fitness_plan_proposals`: the plans assistants propose, which name exercises from the catalogue the contract covers.
- `fitness_health_samples`: which record and revision each Apple Health sample became, written with those records.

While the stored contract is 4 the guard refuses nothing, so applying `schema.sql` leaves a deployed contract 4 website saving as before. A deployment that receives `FC001` treats it as a stored contract newer than it understands: the iPhone records API and device imports answer `426` asking to update the app, pages ask to reload, account deletion asks to reload and deletes nothing, and assistants and other Apple Health importers are asked to try again.

The guard refuses writes with SQLSTATE `FC002` when the stored contract row is missing or its value is below the last raise. The website also refuses to load records in those cases. `bun run db:migrate` initializes contract 4 only when the contract table and the guarded tables are absent. Restore the contract table and its row together with the records and schema objects.

Releases from main before this one name the records, receipts and plan proposals `<name>_c<contract>` once the stored contract reaches 5, and their `schema.sql` creates tables under those names. `schema.sql` keeps a view under each of those names, for every contract from 5 to the stored one, whose reads and writes fail with `FC001`, and a raise adds them for its target. Each view declares the columns those tables had rather than taking the current tables' columns, so a migration can drop, rename or retype columns of `fitness_records`, `fitness_operations` and `fitness_plan_proposals`. Placeholders from earlier releases keep their views and refusing functions, with their owners, privileges, view options and triggers. Applying this `schema.sql` sets each refuser's search path and changes each view to scan its refuser beside an empty record that declares the view's columns, with the same types and collations. Reading the view needs the same privileges and still fails with `FC001`. `schema.sql` from earlier commits either points the views back, which pins the columns until the next migration from current main, or stops at its last statement and changes nothing. Migrate from current main before a migration that changes those columns. After a raise, that code can't load or save records, and its `schema.sql` stops at its first index on one of those views and changes nothing. Release forward rather than rolling back to it.

`bun run db:migrate` applies `schema.sql` in one transaction. It first locks every Fitness table that exists, all at once and without waiting, so it never holds one while waiting for another that a load or save holds. While any is in use it rolls back and tries again after a growing pause, up to 20 times, and each statement after that waits at most two seconds for a lock.

#### Raising the records contract

To raise the active records contract:

1. Apply any schema change using **Deploy Fitness Database** and release the website. Its runtime qualification records `/api/contract` from the staged deployment. The production reply then reports a `highest` that covers the target contract and retains the current `minimum`.
2. Send the iPhone build that declares the target contract to TestFlight with **Deploy Fitness iOS**.
3. Confirm testers can install that TestFlight build.
4. Dispatch **Deploy Fitness Database** on the full qualified `main` SHA with `operation` set to `raise`, the target `contract`, the `testflight_build` number and `testflight_available` checked. Approve the `fitness-database-production` environment when the workflow requests review. The workflow verifies the successful iPhone submission and the production database before raising.
5. Decide from its exit code and the facts it printed last: the stored contract, production's last sample, and the stored contract after that sample:
   - Exit 0: Fitness stores the target before and after the sample, and production reads the same database in the same schema, reports this run's check value and the target as its minimum. The raise is done.
   - "Another raise holds the stored records contract.": wait until that run finishes, then run the command again. With the stored contract as the target it changes nothing and takes a fresh sample.
   - The raise was refused, Fitness stores the contract below the target before and after the sample, and production's last sample reports that contract as its minimum with no fact after its range: the stored contract is unchanged, though the run stored its check value. The facts before them say why, such as a failed sample, a missing TestFlight run, busy tables or a missing write guard. Deal with that cause and run the command again.
   - The raise was refused, Fitness stores the contract below the target, and a fact follows the last sample's range, such as "Production uses a different database.", "Production reads its records contract from another schema of that database." or "Production didn't report this run's check value; another raise may have replaced it, or production runs older code.": find which database, schema and deployment production uses before running the command again.
   - Fitness stores the target, and production's last sample is a valid range from the same database whose `highest` is below the target, or that reports no schema or check value: production runs code from before this release. Its writes to the guarded tables are refused, so records stay as readers of the target contract expect, and its pages and builds can't save. Promote a deployment built from current main through the guarded release route, then run the command again to confirm.
   - Fitness stores the target and production's last sample "answered 503.": read production's `/api/contract` yourself. When its body is `{"error": "This deployment doesn't understand the records contract Fitness stores."}`, promote a deployment built from current main through the guarded release route and run the command again; otherwise check the database role and schema production uses.
   - Only an argument refusal printed: nothing ran. Correct the arguments and run the command again.
   - Anything else: investigate by hand. That includes "Production uses a different database." after a committed raise, a `minimum` other than the stored contract while `highest` supports it, a failed sample, and a stored contract that couldn't be read or that changed during the final sample. Check `fitness_records_contract` in the production database, production's `/api/contract` and which database and schema production uses.

The command prints only the facts it observed, in order, then a line pointing to this section. It never lowers the stored contract, and a raise moves one contract at a time, so the target is the stored contract plus one. `fitness_records_contract` holds the database's identity, `database_id`, which `schema.sql` generates once, and `raise_nonce`. A trigger on that table refuses any update that lowers the stored contract or changes `database_id` with SQLSTATE `FC003`, whatever privileges the role holds. Before its first sample, each run stores a fresh `raise_nonce` as its check value, in a transaction of its own; that is the only write a refused run makes. `/api/contract` reports them as `database` and `nonce`. A copy of the database, such as a Neon branch of it, keeps the identity but not a check value stored after it was copied. The command samples production's `/api/contract` before it changes the stored contract, again after the GitHub check, and with every lock held as the last step before it commits. Each sample refuses redirects, gives up after five seconds and counts only a `200` reply with whole numbers `1 <= minimum <= highest`, a `deployment` and a `database`; the iPhone release reads `/api/contract` the same way. Each sample's facts are the range it reported, with the deployment that answered, then each check it failed. A sample counts for the raise only when its `database` is the command's own, otherwise it says "Production uses a different database."; when it reports a `schema`, otherwise it says "Production didn't report which schema it reads."; when that `schema` is the command's own, otherwise it says "Production reads its records contract from another schema of that database."; and when its `nonce` is this run's, otherwise it says "Production didn't report this run's check value; another raise may have replaced it, or production runs older code.". Until the commit, a failed sample, one whose `highest` is below the target, or one whose `minimum` isn't the stored contract, read under the lock for the last one, stops the raise, leaving the stored contract unchanged. Before raising, GitHub must show a successful Deploy Fitness iOS run of a main commit whose `appContract` is the target or newer, whose archive check logged the build number `--testflight-build` names.

The raise is one transaction. It takes the stored contract with `FOR UPDATE NOWAIT`, so loads and saves that read it first finish and new ones wait, and decides from the value it reads under that lock, so two runs at once raise it once. It refuses unless every guarded table has the write guard installed and enabled for inserts, updates, deletes and truncates: "The write guard isn't installed and enabled on <tables>. Apply schema.sql with bun run db:migrate. The stored contract is unchanged." It locks the guarded tables against writes without waiting, so a write from earlier code either commits before the raise or starts after it and meets the guard; reads carry on. It stores the new contract, the TestFlight build and the time, then proves the guard: with the contract below the target declared, an insert, an update and a delete that change no rows must each fail with `FC001` on every guarded table, each in a savepoint that rolls back. While loads, saves or earlier code's writes hold the stored contract or the tables, each statement gives up after two seconds and the whole raise tries again after a growing pause, up to 40 times, then stops with the stored contract unchanged. Its last step before it commits samples production once more. `/api/contract` reads the stored contract without a lock, so it answers while the raise holds it.

After all database work, the command reads the stored contract, checks that no other raise holds it, takes a fresh sample and reads the stored contract again. It exits 0 only when both reads are the target, no other raise held it, and the sample reads the same database in the same schema, reports this run's check value and reports the target as its minimum.

After a raise, code that declares an older contract, in any deployment, preview or build, still reads records but can't change them. Its pages show the guard's message where they show sync errors, iPhone builds it serves get "Fitness had a problem. Try again shortly." and keep their changes queued, and assistants get "Fitness could not complete this request. Try again shortly." Its logs record `fitness.app.failed` and `fitness.mcp.tool_failed` with the error name `PostgresError`, and the database's log records the guard's message. Roll back only to a deployment whose `/api/contract` reports a `schema` and a `highest` of at least the stored contract, as deployments from this release on do, and release forward rather than rolling back to any other.

### Provider checks

`bunx playwright test -c playwright.provider.config.ts` runs the sign-in, navigation and assistant checks with a Clerk development application and a synthetic account. They delete that account's rows and raise the stored records contract as the raise command does, in the database `DATABASE_URL` names and the schema `FITNESS_DATABASE_SCHEMA` names. So they refuse to run unless that database is kept for them alone and marked once with `COMMENT ON DATABASE <name> IS 'fitness:test-database'`. Never mark the production database, or one that earlier releases also use.
